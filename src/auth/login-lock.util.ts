/**
 * Bloqueo progresivo del login por cuenta, además del rate limit por IP (que
 * no frena a quien prueba contraseñas desde muchas IPs). Cada 5 intentos
 * fallidos seguidos el login queda trabado un rato: 15 min, después 30, 60…
 * hasta un máximo de 24 h. Un login correcto o restablecer la contraseña
 * vuelven el contador a cero.
 */
export const LOGIN_LOCK_THRESHOLD = 5;
const BASE_MINUTES = 15;
const MAX_MINUTES = 24 * 60;

/** Hasta cuándo queda bloqueado tras el intento fallido número `failedCount`. */
export function lockUntilAfterFailure(failedCount: number, now: Date = new Date()): Date | null {
  if (failedCount < LOGIN_LOCK_THRESHOLD || failedCount % LOGIN_LOCK_THRESHOLD) {
    return null;
  }
  const step = failedCount / LOGIN_LOCK_THRESHOLD - 1;
  const minutes = Math.min(BASE_MINUTES * 2 ** step, MAX_MINUTES);
  return new Date(now.getTime() + minutes * 60_000);
}

export function isLoginLocked(
  lockedUntil: Date | string | null | undefined,
  now: Date = new Date(),
): boolean {
  return !!lockedUntil && new Date(lockedUntil).getTime() > now.getTime();
}

/**
 * Lo mismo para emails que no tienen cuenta, en memoria: si sólo se trabaran
 * las cuentas reales, el mensaje de bloqueo revelaría qué emails existen.
 */
export class UnknownEmailAttempts {
  private readonly attempts = new Map<
    string,
    { count: number; lockedUntil: Date | null; at: number }
  >();

  constructor(private readonly maxEntries = 10_000) {}

  isLocked(email: string, now: Date = new Date()): boolean {
    return isLoginLocked(this.attempts.get(this.key(email))?.lockedUntil, now);
  }

  registerFailure(email: string, now: Date = new Date()): void {
    const key = this.key(email);
    const count = (this.attempts.get(key)?.count ?? 0) + 1;
    if (this.attempts.size >= this.maxEntries) this.prune(now);
    this.attempts.set(key, {
      count,
      lockedUntil: lockUntilAfterFailure(count, now),
      at: now.getTime(),
    });
  }

  /** Descarta los intentos de más de un día; si sigue lleno, los más viejos. */
  private prune(now: Date): void {
    const dayAgo = now.getTime() - 24 * 60 * 60_000;
    for (const [key, value] of this.attempts) {
      if (value.at < dayAgo) this.attempts.delete(key);
    }
    while (this.attempts.size >= this.maxEntries) {
      const oldest: string | undefined = this.attempts.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.attempts.delete(oldest);
    }
  }

  private key(email: string): string {
    return (email ?? '').trim().toLowerCase();
  }
}
