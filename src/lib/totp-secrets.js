'use strict';

const crypto = require('node:crypto');

const PREFIX = 'enc:v1:';

function encryptionKey() {
  const configured = process.env.TOTP_ENCRYPTION_KEY || '';
  if (/^[a-f\d]{64}$/i.test(configured)) return Buffer.from(configured, 'hex');
  if (process.env.NODE_ENV === 'production') {
    throw new Error('TOTP_ENCRYPTION_KEY must be a 64-character hex key in production.');
  }
  // Stable development-only fallback. Production never accepts this key.
  return crypto.createHash('sha256').update('mrs-local-development-totp-key').digest();
}

function encryptTotpSecret(secret) {
  if (typeof secret !== 'string' || !secret) throw new TypeError('TOTP secret is required.');
  if (secret.startsWith(PREFIX)) return secret;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return `${PREFIX}${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${ciphertext.toString('hex')}`;
}

function decryptTotpSecret(stored) {
  if (typeof stored !== 'string' || !stored) throw new TypeError('Stored TOTP secret is required.');
  if (!stored.startsWith(PREFIX)) return stored; // legacy plaintext, re-encrypted after successful use
  const [ivHex, tagHex, ciphertextHex, ...extra] = stored.slice(PREFIX.length).split(':');
  if (extra.length || !/^[a-f\d]{24}$/i.test(ivHex || '') || !/^[a-f\d]{32}$/i.test(tagHex || '')
      || !/^(?:[a-f\d]{2})+$/i.test(ciphertextHex || '')) {
    throw new Error('Stored TOTP secret has an invalid format.');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextHex, 'hex')),
    decipher.final()
  ]).toString('utf8');
}

module.exports = { encryptTotpSecret, decryptTotpSecret, isEncryptedTotpSecret: (value) => String(value || '').startsWith(PREFIX) };
