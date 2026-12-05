import {
  base32Decode,
  base32Encode,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  looksLikeRecoveryCode,
  otpauthUri,
  totpCode,
  totpStep,
  verifyTotp,
} from './totp.util';

// Secreto de los vectores de prueba del RFC 6238 (SHA-1): "12345678901234567890".
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

describe('totpCode contra el RFC 6238', () => {
  it.each([
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ])('T=%s → %s', (seconds, expected) => {
    expect(totpCode(RFC_SECRET, totpStep(seconds * 1000), 8)).toBe(expected);
  });

  it('con 6 dígitos son los últimos 6', () => {
    expect(totpCode(RFC_SECRET, totpStep(59_000))).toBe('287082');
  });
});

describe('base32', () => {
  it('ida y vuelta', () => {
    const buf = Buffer.from([0, 1, 2, 250, 255, 128, 64]);
    expect(base32Decode(base32Encode(buf))).toEqual(buf);
  });

  it('el secreto nuevo tiene 160 bits', () => {
    expect(base32Decode(generateTotpSecret())).toHaveLength(20);
  });
});

describe('verifyTotp', () => {
  const secret = generateTotpSecret();
  const now = 1_800_000_000_000;
  const step = totpStep(now);

  it('acepta el código actual y uno de diferencia', () => {
    expect(verifyTotp(secret, totpCode(secret, step), null, now)).toBe(step);
    expect(verifyTotp(secret, totpCode(secret, step - 1), null, now)).toBe(step - 1);
    expect(verifyTotp(secret, totpCode(secret, step + 1), null, now)).toBe(step + 1);
  });

  it('rechaza códigos viejos, de otro secreto o mal formados', () => {
    expect(verifyTotp(secret, totpCode(secret, step - 3), null, now)).toBeNull();
    expect(verifyTotp(generateTotpSecret(), totpCode(secret, step), null, now)).toBeNull();
    expect(verifyTotp(secret, '12345', null, now)).toBeNull();
    expect(verifyTotp(secret, 'abcdef', null, now)).toBeNull();
  });

  it('un código ya usado no vuelve a servir', () => {
    const code = totpCode(secret, step);
    expect(verifyTotp(secret, code, step, now)).toBeNull();
  });

  it('tolera espacios ("123 456")', () => {
    const code = totpCode(secret, step);
    expect(verifyTotp(secret, `${code.slice(0, 3)} ${code.slice(3)}`, null, now)).toBe(step);
  });
});

describe('otpauthUri', () => {
  it('arma la URI que leen las apps', () => {
    const uri = otpauthUri('ABCDEF', 'ana@ejemplo.com');
    expect(uri).toMatch(/^otpauth:\/\/totp\/CamioNex%3Aana%40ejemplo.com\?/);
    expect(uri).toContain('secret=ABCDEF');
    expect(uri).toContain('issuer=CamioNex');
  });
});

describe('códigos de recuperación', () => {
  it('ocho distintos con formato xxxx-xxxx', () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(8);
    expect(new Set(codes).size).toBe(8);
    for (const c of codes) expect(c).toMatch(/^[a-z2-7]{4}-[a-z2-7]{4}$/);
  });

  it('el hash ignora mayúsculas, espacios y guion', () => {
    expect(hashRecoveryCode('ABCD EFGH')).toBe(hashRecoveryCode('abcd-efgh'));
  });

  it('se distinguen de un código de la app', () => {
    expect(looksLikeRecoveryCode('abcd-efgh')).toBe(true);
    expect(looksLikeRecoveryCode('123456')).toBe(false);
  });
});
