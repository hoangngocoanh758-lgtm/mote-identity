// Multibase base58btc encoding/decoding.
//
// The `z` prefix in a multibase string means base58btc. That is what DID
// documents use for publicKeyMultibase, and the Multikey spec follows it.
// Getting this wrong (decoding base58btc as base64url) yields the wrong
// key bytes and a signature that "fails to verify" for no real reason.
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function base58Encode(buf) {
  if (buf.length === 0) return '';
  let zeros = 0;
  while (zeros < buf.length && buf[zeros] === 0) zeros++;
  const digits = [0];
  for (let i = zeros; i < buf.length; i++) {
    let carry = buf[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let out = '1'.repeat(zeros);
  for (let i = digits.length - 1; i >= 0; i--) out += ALPHABET[digits[i]];
  return out;
}

export function base58Decode(str) {
  if (str.length === 0) return Buffer.alloc(0);
  let zeros = 0;
  while (zeros < str.length && str[zeros] === '1') zeros++;
  const bytes = [0];
  for (let i = zeros; i < str.length; i++) {
    const val = ALPHABET.indexOf(str[i]);
    if (val < 0) throw new Error(`invalid base58 character: ${str[i]}`);
    let carry = val;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  const out = Buffer.alloc(zeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) out[zeros + i] = bytes[bytes.length - 1 - i];
  return out;
}

// Multibase with the base58btc prefix.
export const multibaseEncode = (buf) => 'z' + base58Encode(buf);
export const multibaseDecode = (s) => {
  if (!s.startsWith('z')) throw new Error(`expected multibase base58btc prefix "z", got "${s[0]}"`);
  return base58Decode(s.slice(1));
};
