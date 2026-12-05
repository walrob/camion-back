import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';

/**
 * Verificación en dos pasos con códigos de una app (Google Authenticator,
 * Authy, 1Password…): TOTP según RFC 6238, con HMAC-SHA1, 6 dígitos y pasos de
 * 30 segundos, que es lo que entienden todas las apps. Sin dependencias: son
 * pocas líneas y están probadas contra los vectores del RFC.
 */
const STEP_SECONDS = 30;
const DIGITS = 6;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    value = (value << 5) | BASE32.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Secreto nuevo: 20 bytes al azar (160 bits, lo que recomienda el RFC). */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function totpStep(now: number = Date.now()): number {
  return Math.floor(now / 1000 / STEP_SECONDS);
}

/** Código de un paso dado (HOTP con el número de paso como contador). */
export function totpCode(secret: string, step: number, digits = DIGITS): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary = (hmac.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits;
  return String(binary).padStart(digits, '0');
}

/**
 * Paso en el que vale el código, o null. Acepta un paso de diferencia para
 * cada lado (relojes desfasados) y nunca un paso ya usado: un código visto por
 * alguien más no sirve dos veces.
 */
export function verifyTotp(
  secret: string,
  code: string,
  lastUsedStep: number | null = null,
  now: number = Date.now(),
): number | null {
  const clean = (code ?? '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(clean)) return null;
  const current = totpStep(now);
  for (const step of [current - 1, current, current + 1]) {
    if (lastUsedStep !== null && step <= lastUsedStep) continue;
    const expected = Buffer.from(totpCode(secret, step));
    if (timingSafeEqual(expected, Buffer.from(clean))) return step;
  }
  return null;
}

/** Lo que lee la app al escanear el QR. */
export function otpauthUri(secret: string, account: string, issuer = 'CamioNex'): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: String(DIGITS),
    period: String(STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/**
 * Códigos de recuperación, por si se pierde el celular: se muestran una sola
 * vez y se guardan hasheados. Cada uno sirve una vez.
 */
export function generateRecoveryCodes(count = 8): string[] {
  return Array.from({ length: count }, () => {
    const raw = base32Encode(randomBytes(5)).toLowerCase().slice(0, 8);
    return `${raw.slice(0, 4)}-${raw.slice(4)}`;
  });
}

export function hashRecoveryCode(code: string): string {
  const normalized = (code ?? '').toLowerCase().replace(/[^a-z2-7]/g, '');
  return createHash('sha256').update(normalized).digest('hex');
}

/** Un código de recuperación tiene letras: así se distingue de uno de 6 dígitos. */
export function looksLikeRecoveryCode(code: string): boolean {
  return /[a-z]/i.test(code ?? '');
}
