import { decrypt, encrypt, isEncryptionConfigured } from './crypto.util';

describe('crypto.util', () => {
  const original = process.env.ENCRYPTION_KEY;
  afterEach(() => {
    process.env.ENCRYPTION_KEY = original;
  });

  it('cifra y descifra, con un IV distinto cada vez', () => {
    process.env.ENCRYPTION_KEY = 'x'.repeat(40);
    const a = encrypt('JBSWY3DPEHPK3PXP');
    const b = encrypt('JBSWY3DPEHPK3PXP');
    expect(a).not.toBe(b);
    expect(a).not.toContain('JBSWY3DPEHPK3PXP');
    expect(decrypt(a)).toBe('JBSWY3DPEHPK3PXP');
  });

  it('no descifra con otra clave ni si se alteró', () => {
    process.env.ENCRYPTION_KEY = 'x'.repeat(40);
    const payload = encrypt('secreto');
    const parts = payload.split(':');
    const tampered = [...parts.slice(0, 3), Buffer.from('otra cosa').toString('base64')].join(':');
    expect(() => decrypt(tampered)).toThrow();
    process.env.ENCRYPTION_KEY = 'y'.repeat(40);
    expect(() => decrypt(payload)).toThrow();
  });

  it('sin clave, o con una corta, no está configurado', () => {
    delete process.env.ENCRYPTION_KEY;
    expect(isEncryptionConfigured()).toBe(false);
    expect(() => encrypt('a')).toThrow();
    process.env.ENCRYPTION_KEY = 'corta';
    expect(isEncryptionConfigured()).toBe(false);
    process.env.ENCRYPTION_KEY = 'z'.repeat(32);
    expect(isEncryptionConfigured()).toBe(true);
  });
});
