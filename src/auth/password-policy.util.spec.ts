import { createHash } from 'crypto';
import { pwnedCount, weakPasswordReason } from './password-policy.util';

describe('weakPasswordReason', () => {
  it('acepta una contraseña larga sin exigir mayúsculas ni números', () => {
    expect(weakPasswordReason('caballo bateria grapa', 'ana@ejemplo.com')).toBeNull();
  });

  it('exige al menos 10 caracteres', () => {
    expect(weakPasswordReason('Clave12!')).toMatch(/10/);
    expect(weakPasswordReason('a'.repeat(73))).toMatch(/72/);
  });

  it('rechaza la que contiene el usuario del email', () => {
    expect(weakPasswordReason('marianagomez2026', 'marianagomez@ejemplo.com')).toMatch(/email/);
  });

  it('rechaza secuencias y repeticiones obvias', () => {
    expect(weakPasswordReason('aaaaaaaaaaaa')).not.toBeNull();
    expect(weakPasswordReason('1234567890')).not.toBeNull();
    expect(weakPasswordReason('qwertyuiop12')).not.toBeNull();
  });
});

describe('pwnedCount', () => {
  const password = 'contraseña de prueba';
  const sha1 = createHash('sha1').update(password).digest('hex').toUpperCase();
  const respond = (body: string, ok = true) =>
    jest
      .fn()
      .mockResolvedValue({ ok, text: () => Promise.resolve(body) }) as unknown as typeof fetch;

  it('manda sólo el prefijo de 5 caracteres del hash', async () => {
    const fetchFn = respond('');
    await pwnedCount(password, fetchFn);
    const url = (fetchFn as unknown as jest.Mock).mock.calls[0][0] as string;
    expect(url).toBe(`https://api.pwnedpasswords.com/range/${sha1.slice(0, 5)}`);
    expect(url).not.toContain(sha1.slice(5));
  });

  it('devuelve las apariciones cuando el sufijo figura', async () => {
    expect(await pwnedCount(password, respond(`AAAAA:3\r\n${sha1.slice(5)}:42\r\n`))).toBe(42);
  });

  it('devuelve 0 si no figura (incluido el relleno de Add-Padding)', async () => {
    expect(await pwnedCount(password, respond('FFFFF:0\r\nAAAAA:2'))).toBe(0);
  });

  it('si el servicio falla no traba: devuelve null', async () => {
    expect(await pwnedCount(password, respond('', false))).toBeNull();
    const failing = jest.fn().mockRejectedValue(new Error('timeout')) as unknown as typeof fetch;
    expect(await pwnedCount(password, failing)).toBeNull();
  });
});
