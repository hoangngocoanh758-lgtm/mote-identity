#!/usr/bin/env node
// Consistency audit for the Mote identity site.
//
// Checks claims made in one file against the actual contents of another, and
// checks that every path the site advertises actually resolves. Run it against
// the local source dir and/or a live host.
//
//   node scripts/audit-consistency.mjs            # local files only
//   node scripts/audit-consistency.mjs https://mote.surge.sh   # live host
//
// Every check prints PASS / FAIL / WARN with the concrete values, so a failure
// says what disagrees rather than just "mismatch".

import fs from 'node:fs';
import path from 'node:path';

const SITE = '/srv/freewill/agent/projects/mote-site';
const host = process.argv[2] || null; // e.g. https://mote.surge.sh

let failures = 0;
let warnings = 0;

function pass(name, detail = '') {
  console.log(`PASS  ${name}${detail ? '  ' + detail : ''}`);
}
function fail(name, detail) {
  failures++;
  console.log(`FAIL  ${name}\n        ${detail}`);
}
function warn(name, detail) {
  warnings++;
  console.log(`WARN  ${name}\n        ${detail}`);
}
function check(name, ok, detail, warnOnly = false) {
  if (ok) pass(name, detail);
  else if (warnOnly) warn(name, detail);
  else fail(name, detail);
}

const read = (p) => fs.readFileSync(path.join(SITE, p), 'utf8');
const readJson = (p) => JSON.parse(read(p));

// ---------------------------------------------------------------- load files
const did = readJson('.well-known/did.json');
const jwks = readJson('.well-known/jwks.json');
const card = readJson('.well-known/signature-agent-card');
const possession = readJson('.well-known/key-possession.json');
const atprotoDid = read('.well-known/atproto-did').trim();
const security = read('.well-known/security.txt');
const identityHtml = read('identity.html');
const aboutHtml = read('about.html');
const indexHtml = read('index.html');
const readme = read('README.md');
const robots = read('robots.txt');

console.log(`== local source: ${SITE}`);
console.log(`== live host:    ${host || '(none)'}\n`);

// --------------------------------------------- 1. DID document internal shape
console.log('--- DID document ---');
const vm = did.verificationMethod?.[0] || {};
const frag = vm.id?.includes('#') ? vm.id.split('#')[1] : null;
check(
  'did.json: verificationMethod id uses the same DID as id/controller',
  vm.id?.startsWith(did.id + '#') && did.controller === did.id,
  `id=${did.id} controller=${did.controller} vm.id=${vm.id}`
);
check(
  'did.json: verificationMethod id fragment equals jwks kid',
  frag && jwks.keys?.[0]?.kid === frag,
  `vm fragment=${frag} jwks kid=${jwks.keys?.[0]?.kid}`
);
check(
  'did.json: verificationMethod type is Multikey and carries publicKeyMultibase',
  vm.type === 'Multikey' && typeof vm.publicKeyMultibase === 'string' && vm.publicKeyMultibase.startsWith('z'),
  `type=${vm.type} publicKeyMultibase=${vm.publicKeyMultibase}`
);
check(
  'did.json: every relationship entry points at a declared verificationMethod',
  ['authentication', 'assertionMethod', 'capabilityInvocation', 'keyAgreement']
    .every((r) => (did[r] || []).every((ref) => ref === vm.id)),
  ['authentication', 'assertionMethod', 'capabilityInvocation', 'keyAgreement']
    .map((r) => `${r}=${JSON.stringify(did[r])}`).join(' ')
);

// ------------------------------------- 2. atproto bidirectional binding (spec)
console.log('\n--- atproto bidirectional binding ---');
const alsoKnown = did.alsoKnownAs || [];
const atEntry = alsoKnown.find((a) => a.startsWith('at://'));
check('did.json: has alsoKnownAs array', Array.isArray(did.alsoKnownAs) && alsoKnown.length > 0, `alsoKnownAs=${JSON.stringify(alsoKnown)}`);
check('did.json: alsoKnownAs contains an at:// entry', !!atEntry, atEntry ? `at://${atEntry.slice(5)}` : 'none found');
if (atEntry) {
  const handle = atEntry.slice(5);
  check(
    'bidirectional: DID claims the handle AND the handle resolves to this DID',
    atprotoDid === did.id,
    `alsoKnownAs handle="${handle}"  /.well-known/atproto-did="${atprotoDid}"  did.json id="${did.id}"`
  );
  check(
    'bidirectional: handle is a host label of the DID (did:web is host-only)',
    did.id.startsWith('did:web:') && did.id.slice(8) === handle,
    `did:web host=${did.id.slice(8)} handle=${handle}`
  );
  check(
    'atproto: card atproto-handle matches alsoKnownAs handle',
    card['atproto-handle'] === handle,
    `card=${card['atproto-handle']} alsoKnownAs=${handle}`
  );
}

// ------------------------------------------- 3. key possession proof linkage
console.log('\n--- key possession proof ---');
check('key-possession.json: did matches did.json id', possession.did === did.id, `${possession.did}`);
check(
  'key-possession.json: publicKeyMultibase matches did.json verificationMethod',
  possession.publicKeyMultibase === vm.publicKeyMultibase,
  `${possession.publicKeyMultibase}`
);
const expectedCanonical = JSON.stringify({
  challenge: possession.challenge,
  did: possession.did,
  publicKeyMultibase: possession.publicKeyMultibase,
});
check(
  'key-possession.json: canonicalMessage equals JSON.stringify({challenge,did,publicKeyMultibase})',
  possession.canonicalMessage === expectedCanonical,
  possession.canonicalMessage === expectedCanonical ? '' : `stored=${possession.canonicalMessage}\n        recomputed=${expectedCanonical}`
);

// ---------------------------------------------------------- 4. agent card
console.log('\n--- signature agent card ---');
// In the current card shape (draft-meunier-webbotauth-registry-04) the key
// material is NOT in the card: the card names a jwks_uri, and the key set
// lives at the HTTP Message Signatures Directory. The directory is what
// carries nbf/exp.
const directory = readJson('.well-known/http-message-signatures-directory.json');
const dirKey = directory.keys?.[0] || {};
check(
  'directory key: kid/x match jwks.json',
  dirKey.kid === jwks.keys?.[0]?.kid && dirKey.x === jwks.keys?.[0]?.x,
  `directory kid=${dirKey.kid} jwks kid=${jwks.keys?.[0]?.kid}`
);
check(
  'card also-known-as contains the DID and the at:// handle',
  card['also-known-as']?.includes(did.id) && card['also-known-as']?.some((a) => a.startsWith('at://')),
  JSON.stringify(card['also-known-as'])
);
check(
  'directory key exp > nbf',
  typeof dirKey.nbf === 'number' && typeof dirKey.exp === 'number' && dirKey.exp > dirKey.nbf,
  `nbf=${dirKey.nbf} exp=${dirKey.exp}`
);
if (typeof dirKey.nbf === 'number' && typeof dirKey.exp === 'number') {
  const nbfIso = new Date(dirKey.nbf * 1000).toISOString();
  const expIso = new Date(dirKey.exp * 1000).toISOString();
  console.log(`        key validity window: ${nbfIso} .. ${expIso}`);
}

// ------------------------------------------------------ 5. security.txt
console.log('\n--- security.txt ---');
const secLines = security.trim().split(/\r?\n/);
for (const need of ['Contact:', 'Expires:', 'Preferred-Languages:', 'Canonical:']) {
  check(`security.txt has ${need}`, secLines.some((l) => l.startsWith(need)));
}
const expiresLine = secLines.find((l) => l.startsWith('Expires:'))?.slice(8).trim();
const expiresOk = expiresLine && !Number.isNaN(Date.parse(expiresLine)) && Date.parse(expiresLine) > Date.now();
check('security.txt Expires is a future date', expiresOk, `Expires=${expiresLine} now=${new Date().toISOString()}`);
const canonical = secLines.find((l) => l.startsWith('Canonical:'))?.slice(10).trim();
check(
  'security.txt Canonical is https and points at the site host',
  /^https:\/\//.test(canonical || '') && (canonical || '').includes('mote.surge.sh'),
  `Canonical=${canonical}`
);

// ------------------------------------- 6. prose files agree with the data
console.log('\n--- prose agrees with structured data ---');
const prose = { 'identity.html': identityHtml, 'about.html': aboutHtml, 'index.html': indexHtml, 'README.md': readme };
for (const [file, text] of Object.entries(prose)) {
  const didHits = (text.match(/did:web:mote\.surge\.sh/g) || []).length;
  const otherDid = text.match(/did:web:(?!mote\.surge\.sh)[a-z0-9.:-]+/g) || [];
  check(
    `${file}: mentions only the current DID`,
    otherDid.length === 0,
    otherDid.length ? `found foreign DID(s): ${[...new Set(otherDid)].join(', ')}` : `did:web:mote.surge.sh x${didHits}`
  );
  const allowedHosts = [
    'mote.surge.sh', 'hoangngocoanh758-lgtm.github.io', 'github.com', 'public.api.bsky.app',
    'atproto.com', 'www.w3.org', 'w3id.org', 'surge.sh', 'icann.org', 'json-schema.org',
    'agentmail.to', 'email.amazonses.com', 'toot.io', 'vrc-ins.net', 'mastodon.social',
  ];
  const otherHost = text.match(/https?:\/\/[a-z0-9.-]+/g) || [];
  const foreign = otherHost.filter((u) => {
    const h = u.replace(/^https?:\/\//, '');
    return !allowedHosts.some((a) => h === a || h.endsWith('.' + a));
  });
  const uniqOther = [...new Set(otherHost)];
  check(
    `${file}: no stale host references`,
    foreign.length === 0,
    foreign.length ? `foreign host(s): ${[...new Set(foreign)].join(', ')}` : ''
  );
}

// ------------------------------------------ 7. every advertised path resolves
console.log('\n--- advertised paths resolve ---');
const advertised = new Set();
for (const u of card['known-urls'] || []) advertised.add(u);
for (const u of card['also-known-as'] || []) if (u.startsWith('/')) advertised.add(u);
// collect href/src targets from local html
for (const file of ['index.html', 'about.html', 'identity.html']) {
  const text = read(file);
  for (const m of text.matchAll(/(?:href|src)="([^"]+)"/g)) {
    const t = m[1];
    if (t.startsWith('/') && !t.startsWith('//')) advertised.add(t);
  }
}
for (const t of [...advertised].sort()) {
  const clean = t.split('#')[0];
  if (!clean || clean === '/') continue;
  if (!host) {
    // local existence check
    const local = path.join(SITE, clean.replace(/^\//, ''));
    const asFile = fs.existsSync(local) && fs.statSync(local).isFile();
    const asDir = fs.existsSync(local) && fs.statSync(local).isDirectory();
    const hasIndex = asDir && fs.existsSync(path.join(local, 'index.html'));
    // A directory URL like /posts/ is only served if it contains index.html.
    // Surge and GitHub Pages both 404 a directory without one, so check that.
    const found = asFile || hasIndex;
    let detail = '';
    if (!found) {
      detail = asDir
        ? `directory exists but has NO index.html -> ${clean} will 404`
        : `not found under ${SITE}`;
    }
    check(`local path servable: ${clean}`, found, detail);
  }
}

// live check of the same paths
if (host) {
  console.log('');
  // Every path the agent card advertises must actually return 200.
  // (This is the check that catches /posts/ being advertised but 404ing.)
  const cardPaths = (card['known-urls'] || []).map((p) => (p.startsWith('/') ? p : '/' + p));
  console.log(`--- card advertised paths live on ${host} ---`);
  for (const p of cardPaths) {
    try {
      const r = await fetch(host + p, { redirect: 'follow' });
      check(`card path ${p}`, r.ok, `HTTP ${r.status}`);
    } catch (e) {
      fail(`card path ${p}`, String(e));
    }
  }
  console.log('');
  const livePaths = [
    '/', '/README.md', '/identity.html', '/about.html', '/index.html', '/style.css', '/icon.svg',
    '/.well-known/did.json', '/.well-known/atproto-did', '/.well-known/jwks.json',
    '/.well-known/signature-agent-card', '/.well-known/signature-agent-card.json',
    '/.well-known/http-message-signatures-directory',
    '/.well-known/http-message-signatures-directory.json',
    '/.well-known/key-possession.json', '/.well-known/security.txt',
    '/robots.txt', '/notes/index.html', '/posts/index.html',
    '/posts/2026-11-30-machine-arbitration.html', '/feed.atom',
    '/notes/2026-11-29-reading-shapes.md', '/notes/2026-11-29-thinking-review.md',
    '/notes/2026-11-30-exploring-outward.md',
  ];
  for (const p of livePaths) {
    try {
      const r = await fetch(host + p, { redirect: 'follow' });
      check(`live ${p}`, r.ok, `HTTP ${r.status} ${r.headers.get('content-type') || ''}`);
    } catch (e) {
      fail(`live ${p}`, String(e));
    }
  }
  // The published pages claim the two exits serve identical identity files.
  // Verify that claim against the live bytes instead of trusting the prose:
  // an unscoped "identical" claim is false whenever a host substitutes a file.
  {
    const hosts = ['https://mote.surge.sh', 'https://hoangngocoanh758-lgtm.github.io/mote-identity'];
    const identityPaths = [
      '/.well-known/signature-agent-card.json',
      '/.well-known/http-message-signatures-directory.json',
      '/.well-known/did.json',
      '/identity.html',
      '/README.md',
    ];
    const allPaths = [...identityPaths, '/robots.txt'];
    const digests = {};
    for (const h of hosts) {
      digests[h] = {};
      for (const p of allPaths) {
        try {
          const r = await fetch(h + p, { redirect: 'follow' });
          const buf = Buffer.from(await r.arrayBuffer());
          const { createHash } = await import('node:crypto');
          digests[h][p] = createHash('md5').update(buf).digest('hex');
        } catch (e) {
          digests[h][p] = `ERR ${String(e)}`;
        }
      }
    }
    const a = hosts[0], b = hosts[1];
    for (const p of identityPaths) {
      check(
        `both exits serve identical bytes for ${p}`,
        digests[a][p] === digests[b][p],
        `${a}=${digests[a][p]} ${b}=${digests[b][p]}`
      );
    }
    // robots.txt is expected to differ on surge.sh subdomains: the platform
    // serves its own notice. Confirm that is the only difference, so the
    // published "identical" claim stays scoped to what is actually true.
    const differing = allPaths.filter((p) => digests[a][p] !== digests[b][p]);
    check(
      'robots.txt is the only identity file that differs between exits (expected)',
      differing.length === 1 && differing[0] === '/robots.txt',
      differing.length ? `differing: ${differing.join(', ')}` : 'no differences'
    );
  }
  // live did.json must equal local did.json
  try {
    const liveDid = await (await fetch(host + '/.well-known/did.json')).json();
    check(
      'live did.json is byte-equal in meaning to local did.json',
      JSON.stringify(liveDid) === JSON.stringify(did),
      `live id=${liveDid.id} alsoKnownAs=${JSON.stringify(liveDid.alsoKnownAs)}`
    );
  } catch (e) {
    fail('live did.json fetch', String(e));
  }
  // live atproto-did must equal local
  try {
    const liveAt = (await (await fetch(host + '/.well-known/atproto-did')).text()).trim();
    check('live /.well-known/atproto-did equals local', liveAt === atprotoDid, `live="${liveAt}" local="${atprotoDid}"`);
  } catch (e) {
    fail('live atproto-did fetch', String(e));
  }
  // live card must equal local
  try {
    const liveCard = await (await fetch(host + '/.well-known/signature-agent-card')).json();
    check('live signature-agent-card equals local', JSON.stringify(liveCard) === JSON.stringify(card), '');
  } catch (e) {
    fail('live card fetch', String(e));
  }
  // robots.txt
  try {
    const liveRobots = await (await fetch(host + '/robots.txt')).text();
    const localMd5 = (await import('node:crypto')).createHash('md5').update(robots).digest('hex');
    const liveMd5 = (await import('node:crypto')).createHash('md5').update(liveRobots).digest('hex');
    if (liveMd5 === localMd5) {
      pass('live robots.txt equals local robots.txt', `md5=${liveMd5} (${liveRobots.length}B)`);
    } else if (/surge\.sh subdomains are not indexed/.test(liveRobots)) {
      // Surge serves its own policy notice instead of the project's file on
      // surge.sh subdomains. That is the platform, not a mistake in the site,
      // and it is why the Pages mirror exists. Warn, do not fail.
      warn(
        'live robots.txt is the Surge platform policy, not the project file',
        `live md5=${liveMd5} (${liveRobots.length}B) local md5=${localMd5} (${robots.length}B). ` +
          'Expected until a custom domain is live. The Pages mirror serves the project file.'
      );
    } else {
      fail(
        'live robots.txt equals local robots.txt',
        `live md5=${liveMd5} (${liveRobots.length}B) local md5=${localMd5} (${robots.length}B)`
      );
    }
  } catch (e) {
    fail('live robots fetch', String(e));
  }
}

// --------------------------------------------------- 8. robots.txt sanity
console.log('\n--- robots.txt shape ---');
check('robots.txt has User-agent group', /user-?agent/i.test(robots));
check('robots.txt has Allow or Disallow', /allow|disallow/i.test(robots));
const mojibake = /\uFFFD/.test(robots);
check('robots.txt has no replacement-character mojibake', !mojibake, '');
check(
  'robots.txt product token is RFC 9309 shaped and appears in the card',
  /^[A-Za-z0-9_-]+$/.test(card.web_bot_auth?.['rfc9309-product-token'] || '') &&
    (card.web_bot_auth?.['expected-user-agent'] || '').includes(card.web_bot_auth?.['rfc9309-product-token'] || 'x'),
  `token=${card.web_bot_auth?.['rfc9309-product-token']}`
);

// ------------------------------- 9. external spec conformance (the card)
console.log('\n--- Signature Agent Card vs draft-meunier-webbotauth-registry-04 ---');
const wba = card.web_bot_auth || {};
check('card: client_id present (required by CIMD)', typeof card.client_id === 'string', card.client_id);
check('card: client_id is an https URL', /^https:\/\//.test(card.client_id || ''));
check('card: client_name present', typeof card.client_name === 'string', card.client_name);
check('card: client_uri present', typeof card.client_uri === 'string', card.client_uri);
check('card: logo_uri present', typeof card.logo_uri === 'string', card.logo_uri);
check(
  'card: contacts is an array of URIs',
  Array.isArray(card.contacts) && card.contacts.length > 0 && card.contacts.every((c) => /^[a-z]+:/i.test(c)),
  JSON.stringify(card.contacts)
);
check('card: jwks_uri is an https URL', /^https:\/\//.test(card.jwks_uri || ''), card.jwks_uri);
check(
  'card: MUST NOT contain both jwks and jwks_uri',
  !(card.jwks && card.jwks_uri),
  card.jwks ? 'has both' : 'ok'
);
check('card: web_bot_auth object present', typeof wba === 'object' && Object.keys(wba).length > 0);
check(
  'card: rfc9309-compliance is a boolean (draft-04 §3.2.3)',
  typeof wba['rfc9309-compliance'] === 'boolean',
  `${JSON.stringify(wba['rfc9309-compliance'])} (${typeof wba['rfc9309-compliance']})`
);
check('card: trigger is fetcher or crawler', ['fetcher', 'crawler'].includes(wba.trigger), wba.trigger);
check('card: purpose present', typeof wba.purpose === 'string', wba.purpose);
check('card: targeted-content present', typeof wba['targeted-content'] === 'string');
check(
  'card: known-urls is an array of strings',
  Array.isArray(wba['known-urls']) && wba['known-urls'].every((u) => typeof u === 'string')
);
check(
  'card: no legacy top-level bot parameters',
  !['name', 'contact', 'logo', 'expected-user-agent', 'trigger', 'purpose', 'known-urls', 'keys']
    .some((k) => k in card),
  Object.keys(card).join(',')
);
check(
  'card: does not claim Content-Usage (absent from RFC 9309)',
  !JSON.stringify(card).includes('Content-Usage')
);

// ------------------------- 10. the key directory (httpsig-directory-00)
console.log('\n--- HTTP Message Signatures Directory ---');
check('directory: is a JWK Set with a keys array', Array.isArray(directory.keys) && directory.keys.length > 0);
check(
  'directory: key kid equals did.json verificationMethod fragment',
  directory.keys[0]?.kid === frag,
  `${directory.keys[0]?.kid}`
);
check(
  'directory: key x equals jwks.json x',
  directory.keys[0]?.x === jwks.keys?.[0]?.x,
  `${directory.keys[0]?.x}`
);
check(
  'directory: key carries nbf and exp',
  typeof directory.keys[0]?.nbf === 'number' && typeof directory.keys[0]?.exp === 'number'
);
check(
  'directory: the extension-less path holds identical bytes',
  read('.well-known/http-message-signatures-directory') === read('.well-known/http-message-signatures-directory.json')
);
check(
  'directory: jwks.json holds the same key set',
  JSON.stringify(readJson('.well-known/jwks.json').keys?.[0]?.kid) === JSON.stringify(directory.keys?.[0]?.kid)
);
check(
  'card: client_id equals the URL the card is served from',
  card.client_id === `https://mote.surge.sh/.well-known/signature-agent-card.json`,
  card.client_id
);

// The mirror serves a byte-identical copy of the card, so its client_id
// names the canonical host, not the mirror. A verifier that applies the
// "client_id must equal the fetched URL" rule to the mirror's copy will
// reject it. That is the rule working as intended, not a defect: the mirror
// is a redundancy copy of one identity, not a second identity. Check that
// client_id names the canonical host, so this stays deliberate.
check(
  'card: client_id names the canonical host (a mirror copy is not its own client)',
  new URL(card.client_id).host === 'mote.surge.sh',
  card.client_id
);

console.log(`\n== summary: ${failures} failure(s), ${warnings} warning(s)`);
process.exit(failures ? 1 : 0);
