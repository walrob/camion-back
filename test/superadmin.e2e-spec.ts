import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import * as bcryptjs from 'bcryptjs';
import {
  EMPRESA_A,
  EMPRESA_B,
  PASSWORD,
  cerrarEntorno,
  levantarEntorno,
  loginA,
  type EntornoE2E,
} from './helpers/entorno-e2e';

/**
 * Panel de plataforma (fase 8).
 *
 * El superadmin es, por diseño, el agujero del aislamiento que se construyó en
 * la fase 2. Estos tests verifican los dos riesgos que lo hacen aceptable:
 *
 *  - **R8.1**: nadie más puede entrar, y todo lo que hace queda registrado.
 *  - **R8.2**: la impersonación no permite escribir en nombre del cliente.
 */
describe('Superadmin', () => {
  let entorno: EntornoE2E;
  let app: INestApplication;
  let ds: DataSource;

  let tokenSuper: string;
  let tokenAdmin: string;

  const EMAIL_SUPER = 'super@e2e.test';
  const PLATAFORMA_ID = '00000000-0000-4000-8000-0000000000f0';

  jest.setTimeout(180_000);

  beforeAll(async () => {
    entorno = await levantarEntorno();
    app = entorno.app;
    ds = entorno.dataSource;

    // La migración no siembra el usuario si faltan las variables de entorno,
    // así que en los tests se crea acá sobre la empresa plataforma.
    await ds.query(
      'INSERT INTO `user` (`id`,`companyId`,`email`,`name`,`password`,`role`,`emailVerifiedAt`) ' +
        "VALUES (UUID(), ?, ?, 'Super', ?, 'superadmin', NOW())",
      [PLATAFORMA_ID, EMAIL_SUPER, await bcryptjs.hash(PASSWORD, 10)],
    );

    tokenSuper = await login(EMAIL_SUPER);
    tokenAdmin = await loginA(app);
  });

  afterAll(async () => {
    await cerrarEntorno(entorno);
  });

  async function login(email: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD });
    return res.body.token;
  }

  const conSuper = (m: 'get' | 'post' | 'patch', url: string) =>
    request(app.getHttpServer())
      [m](url)
      .set('Authorization', `Bearer ${tokenSuper}`);

  const conAdmin = (m: 'get' | 'post' | 'patch', url: string) =>
    request(app.getHttpServer())
      [m](url)
      .set('Authorization', `Bearer ${tokenAdmin}`);

  describe('R8.1 — sólo el superadmin entra', () => {
    it.each([
      '/api/v1/superadmin/dashboard',
      '/api/v1/superadmin/companies',
      '/api/v1/superadmin/billing',
    ])('un admin de empresa recibe 403 en %s', async (url) => {
      const res = await conAdmin('get', url);
      // 403 del BACKEND, no un redirect del front.
      expect(res.status).toBe(403);
    });

    it('sin token tampoco se entra', async () => {
      const res = await request(app.getHttpServer()).get(
        '/api/v1/superadmin/dashboard',
      );
      expect(res.status).toBe(401);
    });

    it('el superadmin ve todas las empresas', async () => {
      const res = await conSuper('get', '/api/v1/superadmin/companies');
      expect(res.status).toBe(200);

      const ids = res.body.items.map((c: { id: string }) => c.id);
      expect(ids).toContain(EMPRESA_A);
      expect(ids).toContain(EMPRESA_B);
    });

    it('la empresa plataforma no aparece como cliente', async () => {
      const res = await conSuper('get', '/api/v1/superadmin/companies');
      const ids = res.body.items.map((c: { id: string }) => c.id);
      expect(ids).not.toContain(PLATAFORMA_ID);
    });

    it('el tablero calcula MRR y agrupa por estado', async () => {
      const res = await conSuper('get', '/api/v1/superadmin/dashboard');
      expect(res.status).toBe(200);
      expect(typeof res.body.mrr).toBe('number');
      expect(res.body.empresas).toBeGreaterThanOrEqual(2);
      expect(res.body.porEstado).toBeDefined();
    });
  });

  /**
   * Pagos y avisos de Mercado Pago.
   *
   * La segunda consulta es la única ventana a los cobros que **no** terminaron
   * de acreditarse: un aviso sin procesar es plata que el cliente pagó y que,
   * mientras nadie la vea, deriva en un bloqueo que no le corresponde.
   */
  describe('Pagos y avisos de Mercado Pago', () => {
    it.each([
      '/api/v1/superadmin/payments',
      '/api/v1/superadmin/mp-events',
    ])('un admin de empresa recibe 403 en %s', async (url) => {
      const res = await conAdmin('get', url);
      expect(res.status).toBe(403);
    });

    it('los pagos vienen paginados y con el nombre de la empresa', async () => {
      const res = await conSuper('get', '/api/v1/superadmin/payments?limit=5');
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.items)).toBe(true);
      expect(res.body.meta.itemsPerPage).toBe(5);
      for (const p of res.body.items) {
        expect(p.companyName).toBeDefined();
      }
    });

    it('los avisos informan cuántos quedaron sin procesar', async () => {
      const res = await conSuper('get', '/api/v1/superadmin/mp-events');
      expect(res.status).toBe(200);
      expect(typeof res.body.pendientes).toBe('number');
      expect(res.body.meta).toBeDefined();
    });

    it('`soloErrores` deja únicamente los que no terminaron', async () => {
      await ds.query(
        'INSERT INTO `mp_webhook_events` (`id`,`type`,`resourceId`,`error`) ' +
          "VALUES (UUID(), 'payment', ?, 'MP no respondió')",
        [`e2e-${Date.now()}`],
      );

      const res = await conSuper(
        'get',
        '/api/v1/superadmin/mp-events?soloErrores=1',
      );

      expect(res.status).toBe(200);
      expect(res.body.items.length).toBeGreaterThan(0);
      for (const a of res.body.items) {
        expect(a.processedAt).toBeNull();
      }
    });

    it('reprocesar un aviso inexistente da 404, no un 500', async () => {
      const res = await conSuper(
        'post',
        '/api/v1/superadmin/mp-events/00000000-0000-4000-8000-000000000999/retry',
      );
      expect(res.status).toBe(404);
    });
  });

  describe('Auditoría de las acciones', () => {
    const ultimoRegistro = async (action: string) => {
      const [fila] = await ds.query(
        'SELECT * FROM `audit_logs` WHERE `action` = ? ORDER BY `createdAt` DESC LIMIT 1',
        [action],
      );
      return fila;
    };

    it('ver la ficha de una empresa queda registrado', async () => {
      const res = await conSuper('get', `/api/v1/superadmin/companies/${EMPRESA_B}`);
      expect(res.status).toBe(200);

      const log = await ultimoRegistro('superadmin.viewed_company');
      expect(log).toBeDefined();
      expect(log.companyId).toBe(EMPRESA_B);
      expect(log.actorRole).toBe('superadmin');
    });

    it('cambiar el estado de una empresa queda registrado con el motivo', async () => {
      const res = await conSuper(
        'patch',
        `/api/v1/superadmin/companies/${EMPRESA_B}/status`,
      ).send({ status: 'defaulter', motivo: 'Falta de pago de agosto' });

      expect(res.status).toBe(200);
      expect(res.body.anterior).toBe('active');
      expect(res.body.actual).toBe('defaulter');

      const log = await ultimoRegistro('company.status_changed');
      const meta = JSON.parse(log.metadata);
      expect(meta.de).toBe('active');
      expect(meta.a).toBe('defaulter');
      expect(meta.motivo).toBe('Falta de pago de agosto');

      // Se deja como estaba para no afectar a los tests que siguen.
      await conSuper(
        'patch',
        `/api/v1/superadmin/companies/${EMPRESA_B}/status`,
      ).send({ status: 'active' });
    });

    it('cambiar un plan queda registrado y se refleja en el cliente', async () => {
      const res = await conSuper(
        'patch',
        `/api/v1/superadmin/companies/${EMPRESA_A}/plan`,
      ).send({ planCode: 'corporate', motivo: 'Upgrade comercial' });

      expect(res.status).toBeLessThan(300);

      const log = await ultimoRegistro('company.plan_changed');
      expect(log.companyId).toBe(EMPRESA_A);

      // Criterio de aceptación: el cliente lo ve sin volver a loguearse.
      const { PlanContextService } = await import(
        'src/plans/plan-context.service'
      );
      app.get(PlanContextService).invalidarTodo();

      const sesion = await conAdmin('get', '/api/v1/auth/session');
      expect(sesion.body.plan.code).toBe('corporate');
    });

    it('editar un plan del catálogo se registra como acción global', async () => {
      const res = await conSuper('patch', '/api/v1/superadmin/plans/control').send(
        { baseFee: 61000 },
      );
      expect(res.status).toBe(200);
      expect(Number(res.body.baseFee)).toBe(61000);

      const log = await ultimoRegistro('plan.updated');
      // Sin empresa: no es de ningún cliente.
      expect(log.companyId).toBeNull();
    });

    it('un admin de empresa sólo ve la auditoría de su empresa', async () => {
      const res = await conAdmin('get', `/api/v1/audit-log?companyId=${EMPRESA_B}`);
      expect(res.status).toBe(200);

      // Pidió la de OTRA empresa: el filtro sale del token, no del parámetro.
      const ajenos = res.body.items.filter(
        (l: { companyId: string }) => l.companyId !== EMPRESA_A,
      );
      expect(ajenos).toEqual([]);
    });
  });

  describe('3.1 — ficha de soporte en lugar de impersonación', () => {
    it('ya no se puede entrar a la cuenta del cliente', async () => {
      const res = await conSuper(
        'post',
        `/api/v1/superadmin/companies/${EMPRESA_B}/impersonate`,
      ).send({ motivo: 'prueba' });
      expect(res.status).toBe(404);
    });

    it('la ficha trae estado, uso y usuarios, sin datos de operación', async () => {
      const res = await conSuper('get', `/api/v1/superadmin/companies/${EMPRESA_B}/support`);
      expect(res.status).toBe(200);
      expect(res.body.empresa.id).toBe(EMPRESA_B);
      expect(typeof res.body.uso.camiones).toBe('number');
      expect(Array.isArray(res.body.usuarios)).toBe(true);
      // Lista blanca: ni contraseñas ni secretos, aunque vengan en la entidad.
      const texto = JSON.stringify(res.body);
      expect(texto).not.toMatch(/password|totpSecret|cuit"/i);
    });

    it('cada consulta queda en el audit log con la empresa', async () => {
      const [log] = await ds.query(
        'SELECT * FROM `audit_logs` WHERE `action` = ? ORDER BY `createdAt` DESC LIMIT 1',
        ['superadmin.viewed_support_sheet'],
      );
      expect(log.companyId).toBe(EMPRESA_B);
    });

    it('un admin de empresa no la puede pedir', async () => {
      const res = await conAdmin('get', `/api/v1/superadmin/companies/${EMPRESA_B}/support`);
      expect(res.status).toBe(403);
    });
  });
});
