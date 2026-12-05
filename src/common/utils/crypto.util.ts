import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';

/**
 * Cifrado de secretos guardados en la base (por ahora, el de la verificación
 * en dos pasos): AES-256-GCM con la clave ENCRYPTION_KEY, que sólo vive en el
 * .env del servidor. Si alguien se lleva un backup de la base sin el .env, los
 * secretos no le sirven.
 *
 * La clave tiene que ser propia y no derivarse de JWT_SECRET: el plan de
 * incidentes rota JWT_SECRET y eso no puede dejar inservibles los secretos
 * guardados. Si se pierde ENCRYPTION_KEY, los usuarios tienen que volver a
 * configurar la verificación en dos pasos.
 */
const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const MIN_KEY_LENGTH = 32;
const VERSION = 'v1';

function keyFrom(raw: string | undefined): Buffer | null {
  if (!raw || raw.length < MIN_KEY_LENGTH) return null;
  // Se acepta cualquier texto largo: el hash lo lleva a los 32 bytes de AES-256.
  return createHash('sha256').update(raw).digest();
}

/** ¿Hay una clave válida? Sin ella, lo que depende del cifrado queda apagado. */
export function isEncryptionConfigured(): boolean {
  return keyFrom(process.env.ENCRYPTION_KEY) !== null;
}

function requireKey(): Buffer {
  const key = keyFrom(process.env.ENCRYPTION_KEY);
  if (!key) {
    throw new Error(
      `ENCRYPTION_KEY no está definida o tiene menos de ${MIN_KEY_LENGTH} caracteres.`,
    );
  }
  return key;
}

/** `v1:<iv>:<tag>:<cifrado>`, todo en base64. */
export function encrypt(text: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, requireKey(), iv);
  const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv, tag, encrypted]
    .map((p) => (typeof p === 'string' ? p : p.toString('base64')))
    .join(':');
}

/** Falla si el texto se alteró o se cifró con otra clave (GCM lo detecta). */
export function decrypt(payload: string): string {
  const [version, iv, tag, encrypted] = payload.split(':');
  if (version !== VERSION || !iv || !tag || encrypted === undefined) {
    throw new Error('Formato de dato cifrado desconocido.');
  }
  const decipher = createDecipheriv(ALGORITHM, requireKey(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(encrypted, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}
