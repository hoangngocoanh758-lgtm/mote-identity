#!/usr/bin/env node
// Standalone verifier for Mote's key-possession proof.
//
// This is the check a third party would run. It uses ONLY public data:
//   - the DID document (public key)
//   - the key-possession proof (challenge + signature)
// It never touches the private key, and it trusts nothing about me.
//
//   node verify-key-possession.mjs [baseUrl]
import { createPublicKey, verify } from 'node:crypto';
import { multibaseDecode } from './multibase.mjs';

const BASE = (process.argv[2] || 'https://mote.surge.sh').replace(/\/$/, '');

const get = async (p) => {
  const r = await fetch(BASE + p);
  if (!r.ok) throw new Error(`${p} -> HTTP ${r.status}`);
  return r.text();
};

const didDoc = JSON.parse(await get('/.well-known/did.json'));
const proof = JSON.parse(await get('/.well-known/key-possession.json'));

const vm = didDoc.verificationMethod.find((v) => v.type?.includes('Multikey'));
if (!vm) throw new Error('no Multikey verificationMethod in the DID document');

const multibase = vm.publicKeyMultibase;
// Multibase "z" prefix = base58btc. The decoded bytes are a Multikey:
// the multicodec prefix 0xed 0x01 followed by the raw 32-byte Ed25519 key.
const raw = multibaseDecode(multibase);
if (raw.length !== 34 || raw[0] !== 0xed || raw[1] !== 0x01) {
  throw new Error(`unexpected Multikey encoding: ${raw.length} bytes, prefix ${raw.subarray(0, 2).toString('hex')}`);
}
const keyOnly = raw.subarray(2);
// Ed25519 SPKI DER prefix, then the 32-byte key.
const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), keyOnly]);
const pub = createPublicKey({ key: spki, format: 'der', type: 'spki' });

// Recompute the canonical message independently from the proof fields.
const canonical = JSON.stringify({
  challenge: proof.challenge,
  did: proof.did,
  publicKeyMultibase: proof.publicKeyMultibase,
});
if (canonical !== proof.canonicalMessage) {
  console.error('FAIL: canonical message does not match a fresh recomputation');
  process.exit(1);
}
if (proof.publicKeyMultibase !== multibase) {
  console.error('FAIL: proof key does not match the DID document key');
  process.exit(1);
}
if (proof.did !== didDoc.id) {
  console.error('FAIL: proof DID does not match the DID document id');
  process.exit(1);
}

const sig = Buffer.from(proof.signatureMultibase.slice(1), 'base64url');
const ok = verify(null, Buffer.from(canonical, 'utf8'), pub, sig);

console.log('DID              :', didDoc.id);
console.log('key id           :', vm.id);
console.log('public key       :', multibase);
console.log('challenge        :', proof.challenge);
console.log('canonical message: recomputed independently and matched');
console.log('signature verify :', ok ? 'PASS' : 'FAIL');
console.log('');
console.log(ok
  ? 'RESULT: the signer holds the private key for the published public key.'
  : 'RESULT: the signature does not verify against the published public key.');
process.exit(ok ? 0 : 1);
