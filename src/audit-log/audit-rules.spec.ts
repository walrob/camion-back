import {
  auditActionFor,
  entityOf,
  firstId,
  HTTP_AUDIT,
  REDACTED,
  redactAuditBody,
  routeSegments,
} from './audit-rules';

const ID = '3f2a8c1e-1111-4222-8333-444455556666';

describe('audit-rules (auditoría 3.2)', () => {
  it('parte la ruta sin prefijo ni query', () => {
    expect(routeSegments(`/api/v1/hr/employees/${ID}?x=1`)).toEqual(['hr', 'employees', ID]);
    expect(entityOf(['hr', 'employees', ID])).toBe('hr/employees');
    expect(entityOf(['trucks', ID])).toBe('trucks');
    expect(firstId(['trucks', ID, 'file'])).toBe(ID);
  });

  it('registra todas las escrituras', () => {
    expect(auditActionFor('POST', ['trucks'])).toBe(HTTP_AUDIT.CREATE);
    expect(auditActionFor('PATCH', ['trips', ID])).toBe(HTTP_AUDIT.UPDATE);
    expect(auditActionFor('DELETE', ['documents', ID])).toBe(HTTP_AUDIT.DELETE);
  });

  it('registra lecturas sensibles, descargas y exportaciones; no los listados', () => {
    expect(auditActionFor('GET', ['hr', 'employees', ID])).toBe(HTTP_AUDIT.READ);
    expect(auditActionFor('GET', ['hr', 'certifications', ID, 'file'])).toBe(HTTP_AUDIT.READ);
    expect(auditActionFor('GET', ['attachments', ID, 'url'])).toBe(HTTP_AUDIT.READ);
    expect(auditActionFor('GET', ['trips', 'export'])).toBe(HTTP_AUDIT.EXPORT);
    expect(auditActionFor('GET', ['data-export'])).toBe(HTTP_AUDIT.EXPORT);
    expect(auditActionFor('GET', ['hr', 'employees'])).toBeNull();
    expect(auditActionFor('GET', ['trucks', ID])).toBeNull();
  });

  it('excluye el ruido', () => {
    expect(auditActionFor('POST', ['webhooks', 'mercadopago'])).toBeNull();
    expect(auditActionFor('POST', ['auth', 'change-dark'])).toBeNull();
    expect(auditActionFor('POST', ['auth', 'login'])).toBeNull();
    expect(auditActionFor('PATCH', ['notifications', ID, 'read'])).toBeNull();
  });

  it('oculta credenciales a cualquier profundidad', () => {
    const body = redactAuditBody({
      email: 'ana@x.com',
      password: 'secreta',
      passwordNew: 'otra',
      nested: [{ token: 'abc', code: '123456', ok: 1 }],
    }) as Record<string, unknown>;
    expect(body.email).toBe('ana@x.com');
    expect(body.password).toBe(REDACTED);
    expect(body.passwordNew).toBe(REDACTED);
    expect(body.nested).toEqual([{ token: REDACTED, code: REDACTED, ok: 1 }]);
  });
});
