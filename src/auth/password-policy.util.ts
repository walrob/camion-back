import { BadRequestException } from '@nestjs/common';
import { createHash } from 'crypto';

/**
 * Regla de contraseñas nuevas (registro, cambio, primer ingreso, restablecer):
 * al menos 10 caracteres y que no figure en filtraciones conocidas. No se
 * exigen mayúsculas ni números: el largo protege más que la combinación y la
 * combinación empuja a contraseñas predecibles ("Clave123"). Las contraseñas
 * que ya existen siguen sirviendo para entrar.
 */
export const PASSWORD_MIN_LENGTH = 10;
// bcrypt sólo mira los primeros 72 bytes: más largo se trunca en silencio.
export const PASSWORD_MAX_LENGTH = 72;
export const PASSWORD_LENGTH_MESSAGE = `La contraseña tiene que tener entre ${PASSWORD_MIN_LENGTH} y ${PASSWORD_MAX_LENGTH} caracteres.`;

const PWNED_URL = 'https://api.pwnedpasswords.com/range/';
const PWNED_TIMEOUT_MS = 3000;

/** Motivo por el que no se acepta la contraseña (sin consultas externas), o null. */
export function weakPasswordReason(password: string, email?: string): string | null {
  const value = password ?? '';
  if (value.length < PASSWORD_MIN_LENGTH || value.length > PASSWORD_MAX_LENGTH) {
    return PASSWORD_LENGTH_MESSAGE;
  }
  const lower = value.toLowerCase();
  const user = (email ?? '').split('@')[0].toLowerCase();
  if (user.length >= 4 && lower.includes(user)) {
    return 'La contraseña no puede contener tu email.';
  }
  if (/^(.)\1+$/.test(value) || /^(0123456789|1234567890|abcdefghij|qwertyuiop)/i.test(value)) {
    return 'Esa contraseña es muy fácil de adivinar.';
  }
  return null;
}

/**
 * Cuántas veces aparece la contraseña en filtraciones (Have I Been Pwned).
 * Por k-anonymity: sólo viajan los 5 primeros caracteres del SHA-1, nunca la
 * contraseña ni el hash completo. Si el servicio no responde devuelve null y
 * no se traba a nadie por eso.
 */
export async function pwnedCount(
  password: string,
  fetchFn: typeof fetch = fetch,
): Promise<number | null> {
  const sha1 = createHash('sha1').update(password).digest('hex').toUpperCase();
  const prefix = sha1.slice(0, 5);
  const suffix = sha1.slice(5);
  try {
    const res = await fetchFn(PWNED_URL + prefix, {
      // Respuestas de largo parejo: tampoco se deduce nada por el tamaño.
      headers: { 'Add-Padding': 'true', 'User-Agent': 'password-check' },
      signal: AbortSignal.timeout(PWNED_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = await res.text();
    for (const line of body.split('\n')) {
      const [hashSuffix, count] = line.trim().split(':');
      if (hashSuffix === suffix) return Number(count) || 0;
    }
    return 0;
  } catch {
    return null;
  }
}

export const PASSWORD_PWNED_MESSAGE =
  'Esa contraseña apareció en filtraciones de datos de otros sitios. Elegí otra.';

/**
 * Valida una contraseña nueva elegida por la persona (registro, cambio, primer
 * ingreso, restablecer): la regla local y, después, las filtraciones.
 */
export async function assertNewPassword(password: string, email?: string): Promise<void> {
  const reason = weakPasswordReason(password, email);
  if (reason) throw new BadRequestException(reason);
  // Los tests (y quien no tenga salida a internet) lo apagan con PASSWORD_PWNED_CHECK=false.
  if (process.env.PASSWORD_PWNED_CHECK === 'false') return;
  if (((await pwnedCount(password)) ?? 0) > 0) {
    throw new BadRequestException(PASSWORD_PWNED_MESSAGE);
  }
}
