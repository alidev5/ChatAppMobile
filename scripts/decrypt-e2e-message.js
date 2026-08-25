/**
 * Decrypt one of YOUR E2E messages on this PC.
 * Do not paste your phrase into chat, email, or git.
 *
 * 1. Copy scripts/decrypt-e2e.example.json to decrypt-e2e.local.json
 * 2. Fill phrase + the same Mongo/API contentE2e fields
 * 3. From mobile/:  node scripts/decrypt-e2e-message.js
 */
const fs = require('fs');
const path = require('path');
const nacl = require('tweetnacl');

const inputPath = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(__dirname, 'decrypt-e2e.local.json');

if (!fs.existsSync(inputPath)) {
  console.error('Create this file first (copy the example):');
  console.error('  ' + path.join(__dirname, 'decrypt-e2e.local.json'));
  process.exit(1);
}

const wordlistSrc = fs.readFileSync(path.join(__dirname, '../src/core/e2e/wordlist.ts'), 'utf8');
const WORDS = [...wordlistSrc.matchAll(/'([a-z]+)'/g)].map(m => m[1]);
if (WORDS.length !== 256) {
  console.error('wordlist.ts must have 256 words, found', WORDS.length);
  process.exit(1);
}

function keysFromPhrase(phrase) {
  const words = String(phrase || '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length !== 16) {
    throw new Error('Phrase must be exactly 16 words. You have ' + words.length);
  }
  const entropy = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    const idx = WORDS.indexOf(words[i]);
    if (idx < 0) throw new Error('Unknown word: ' + words[i]);
    entropy[i] = idx;
  }
  const secretKey = nacl.hash(entropy).subarray(0, nacl.box.secretKeyLength);
  const { publicKey } = nacl.box.keyPair.fromSecretKey(secretKey);
  return { publicKey, secretKey };
}

function fromB64(s) {
  return new Uint8Array(Buffer.from(String(s || ''), 'base64'));
}

const input = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
const payload = input.contentE2e && typeof input.contentE2e === 'object' ? input.contentE2e : input;
const phrase = input.phrase;
const senderPublicKey = payload.senderPublicKey || input.senderPublicKey;
const box = payload.forSender || input.forSender;

if (!phrase) throw new Error('Add "phrase": "your 16 words"');
if (!senderPublicKey) {
  throw new Error(
    'You have the box, but still need senderPublicKey from the SAME contentE2e object.'
  );
}
if (!box || !box.n || !box.b) {
  throw new Error('Need forSender: { "n": "...", "b": "..." }');
}

const me = keysFromPhrase(phrase);
const opened = nacl.box.open(fromB64(box.b), fromB64(box.n), fromB64(senderPublicKey), me.secretKey);

console.log('Your public key from the phrase:');
console.log(Buffer.from(me.publicKey).toString('base64'));
console.log('senderPublicKey on the message:');
console.log(senderPublicKey);

if (!opened) {
  console.error('\nDecrypt failed (null).');
  console.error('Usual causes:');
  console.error('- phrase is not the account that SENT this message');
  console.error('- senderPublicKey is from a different message');
  console.error('- you copied forRecipient instead of forSender (or swapped n/b)');
  process.exit(1);
}

const text = Buffer.from(opened).toString('utf8');
console.log('\nDecrypted plaintext:');
try {
  const parsed = JSON.parse(text);
  console.log(JSON.stringify(parsed, null, 2));
  if (parsed.fileKey) {
    console.log('\nThis message has a file key. S3 bytes are scrambled with that key (encf1 + secretbox).');
  }
} catch {
  console.log(text);
}
