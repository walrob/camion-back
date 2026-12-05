import { ExecutionContext } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AppThrottlerGuard } from './app-throttler.guard';

/**
 * Qué se cuenta en el rate limit: el usuario si el token está bien firmado, la
 * IP en cualquier otro caso. Que el guard esté enganchado lo prueba
 * `test/rate-limit.e2e-spec.ts`.
 */
describe('AppThrottlerGuard', () => {
  const jwt = new JwtService({ secret: 'secreto-de-prueba' });
  const guard = new AppThrottlerGuard(
    [] as never,
    {} as never,
    {} as never,
    jwt,
  ) as unknown as {
    getTracker(req: Record<string, unknown>): Promise<string>;
    shouldSkip(ctx: ExecutionContext): Promise<boolean>;
  };

  const requestCon = (headers: Record<string, string>, ip = '10.0.0.1') => ({
    headers,
    ip,
  });
  const bearer = (payload: object, secret = 'secreto-de-prueba') => ({
    authorization: `Bearer ${jwt.sign(payload, { secret })}`,
  });

  it('con un token válido cuenta por usuario, venga de la IP que venga', async () => {
    const desdeLaOficina = await guard.getTracker(requestCon(bearer({ id: 'ana' }), '200.1.1.1'));
    const desdeLaCasa = await guard.getTracker(requestCon(bearer({ id: 'ana' }), '200.9.9.9'));
    expect(desdeLaOficina).toBe('user:ana');
    expect(desdeLaCasa).toBe('user:ana');
  });

  it('separa a dos usuarios que salen por la misma IP', async () => {
    const ana = await guard.getTracker(requestCon(bearer({ id: 'ana' }), '200.1.1.1'));
    const beto = await guard.getTracker(requestCon(bearer({ id: 'beto' }), '200.1.1.1'));
    expect(ana).not.toBe(beto);
  });

  it('un token inventado cuenta por IP: no da un balde nuevo por request', async () => {
    const a = await guard.getTracker(requestCon({ authorization: 'Bearer inventado-1' }));
    const b = await guard.getTracker(requestCon({ authorization: 'Bearer inventado-2' }));
    const firmadoConOtraClave = await guard.getTracker(
      requestCon(bearer({ id: 'x' }, 'otra-clave')),
    );
    expect(a).toBe('ip:10.0.0.1');
    expect(b).toBe('ip:10.0.0.1');
    expect(firmadoConOtraClave).toBe('ip:10.0.0.1');
  });

  it('sin token cuenta por IP', async () => {
    expect(await guard.getTracker(requestCon({}, '1.2.3.4'))).toBe('ip:1.2.3.4');
  });

  it('se apaga con THROTTLE_ENABLED=false', async () => {
    const previo = process.env.THROTTLE_ENABLED;
    process.env.THROTTLE_ENABLED = 'false';
    expect(await guard.shouldSkip({} as ExecutionContext)).toBe(true);
    process.env.THROTTLE_ENABLED = 'true';
    expect(await guard.shouldSkip({} as ExecutionContext)).toBe(false);
    process.env.THROTTLE_ENABLED = previo;
  });
});
