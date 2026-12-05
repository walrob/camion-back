import * as express from 'express';
import * as request from 'supertest';
import { securityHeaders } from './security-headers';

const appWith = (isProd: boolean) => {
  const app = express();
  app.use(securityHeaders(isProd));
  app.get('/ping', (_req, res) => {
    res.json({ ok: true });
  });
  return app;
};

describe('securityHeaders', () => {
  it('en producción cierra la CSP y los iframes', async () => {
    const res = await request(appWith(true)).get('/ping').expect(200);
    expect(res.headers['content-security-policy']).toBe(
      "default-src 'none';frame-ancestors 'none'",
    );
    expect(res.headers['strict-transport-security']).toBe('max-age=31536000; includeSubDomains');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    // Front y API en el mismo sitio: nadie más puede embeber lo que sirve la API.
    expect(res.headers['cross-origin-resource-policy']).toBe('same-site');
  });

  it('fuera de producción no manda CSP (Swagger la necesita abierta)', async () => {
    const res = await request(appWith(false)).get('/ping').expect(200);
    expect(res.headers['content-security-policy']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});
