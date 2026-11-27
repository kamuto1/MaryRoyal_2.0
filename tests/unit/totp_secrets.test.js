import { describe, it, expect, vi, afterEach } from 'vitest';
const { encryptTotpSecret, decryptTotpSecret, isEncryptedTotpSecret } = require('../../src/lib/totp-secrets');

describe('TOTP secret encryption at rest', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('encrypts and decrypts with a configured 256-bit key', () => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('TOTP_ENCRYPTION_KEY', 'a'.repeat(64));
    const encrypted = encryptTotpSecret('JBSWY3DPEHPK3PXP');
    expect(encrypted).not.toContain('JBSWY3DPEHPK3PXP');
    expect(isEncryptedTotpSecret(encrypted)).toBe(true);
    expect(decryptTotpSecret(encrypted)).toBe('JBSWY3DPEHPK3PXP');
  });

  it('reads legacy plaintext so successful verification can migrate it', () => {
    expect(isEncryptedTotpSecret('JBSWY3DPEHPK3PXP')).toBe(false);
    expect(decryptTotpSecret('JBSWY3DPEHPK3PXP')).toBe('JBSWY3DPEHPK3PXP');
  });

  it('rejects ciphertext modified after encryption', () => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('TOTP_ENCRYPTION_KEY', 'b'.repeat(64));
    const encrypted = encryptTotpSecret('JBSWY3DPEHPK3PXP');
    const changed = encrypted.slice(0, -2) + '00';
    expect(() => decryptTotpSecret(changed)).toThrow();
  });

  it('requires a strong configured key in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('TOTP_ENCRYPTION_KEY', '');
    expect(() => encryptTotpSecret('JBSWY3DPEHPK3PXP')).toThrow(/TOTP_ENCRYPTION_KEY/);
  });
});
