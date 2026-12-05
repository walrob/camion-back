import { isLoginLocked, lockUntilAfterFailure, UnknownEmailAttempts } from './login-lock.util';

const now = new Date('2026-11-29T12:00:00Z');
const minutesAfter = (d: Date | null) => (d ? (d.getTime() - now.getTime()) / 60_000 : null);

describe('lockUntilAfterFailure', () => {
  it('no bloquea antes del quinto intento ni entre umbrales', () => {
    for (const n of [1, 2, 3, 4, 6, 7, 9, 11]) {
      expect(lockUntilAfterFailure(n, now)).toBeNull();
    }
  });

  it('duplica el bloqueo en cada umbral', () => {
    expect(minutesAfter(lockUntilAfterFailure(5, now))).toBe(15);
    expect(minutesAfter(lockUntilAfterFailure(10, now))).toBe(30);
    expect(minutesAfter(lockUntilAfterFailure(15, now))).toBe(60);
  });

  it('no pasa de 24 horas', () => {
    expect(minutesAfter(lockUntilAfterFailure(100, now))).toBe(24 * 60);
  });
});

describe('isLoginLocked', () => {
  it('sólo mientras no venció', () => {
    expect(isLoginLocked(new Date(now.getTime() + 1000), now)).toBe(true);
    expect(isLoginLocked(new Date(now.getTime() - 1000), now)).toBe(false);
    expect(isLoginLocked(null, now)).toBe(false);
  });
});

describe('UnknownEmailAttempts', () => {
  it('bloquea un email inexistente igual que una cuenta', () => {
    const attempts = new UnknownEmailAttempts();
    for (let i = 0; i < 4; i++) attempts.registerFailure('X@ejemplo.com ', now);
    expect(attempts.isLocked('x@ejemplo.com', now)).toBe(false);
    attempts.registerFailure('x@ejemplo.com', now);
    expect(attempts.isLocked('x@ejemplo.com', now)).toBe(true);
    expect(attempts.isLocked('x@ejemplo.com', new Date(now.getTime() + 16 * 60_000))).toBe(false);
  });

  it('no crece sin límite', () => {
    const attempts = new UnknownEmailAttempts(3);
    for (let i = 0; i < 10; i++) attempts.registerFailure(`u${i}@ejemplo.com`, now);
    // El tope se respeta descartando los más viejos.
    expect(
      (attempts as unknown as { attempts: Map<string, unknown> }).attempts.size,
    ).toBeLessThanOrEqual(3);
  });
});
