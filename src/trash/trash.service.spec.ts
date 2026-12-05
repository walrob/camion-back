import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Employee } from 'src/hr/entities/employee.entity';
import { Certification } from 'src/hr/entities/certification.entity';
import { TrashService } from './trash.service';

const ID = '3f2a8c1e-1111-4222-8333-444455556666';
const user = (role: string) => ({ id: 'u1', companyId: 'e1', role });

function armar(rows: Record<string, any>, vivos: Record<string, boolean> = {}) {
  const repos = new Map<unknown, any>();
  const repoDe = (entity: any) => {
    if (!repos.has(entity)) {
      repos.set(entity, {
        find: jest.fn().mockResolvedValue([]),
        findOne: jest.fn().mockResolvedValue(rows[entity.name] ?? null),
        exists: jest.fn().mockResolvedValue(vivos[entity.name] ?? false),
        restore: jest.fn().mockResolvedValue(undefined),
        update: jest.fn().mockResolvedValue(undefined),
      });
    }
    return repos.get(entity);
  };
  const limits = { assertCanCreate: jest.fn().mockResolvedValue(undefined) };
  const service = new TrashService({ getRepository: repoDe } as never, limits as never);
  return { service, repoDe, limits };
}

describe('TrashService (auditoría 3.3, papelera)', () => {
  it('cada rol ve sólo lo que puede borrar', () => {
    const { service } = armar({});
    expect(service.kindsFor(user('hr') as never)).toEqual(['employees', 'certifications', 'movements']);
    expect(service.kindsFor(user('driver') as never)).toEqual([]);
    expect(service.kindsFor(user('admin') as never)).toHaveLength(11);
  });

  it('no deja recuperar a quien no puede borrar', async () => {
    const { service } = armar({});
    await expect(service.restore('employees', ID, user('dispatcher') as never)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('si no está en la papelera responde 404 (también si es de otra empresa)', async () => {
    const { service, repoDe } = armar({});
    await expect(service.restore('trucks', ID, user('admin') as never)).rejects.toBeInstanceOf(NotFoundException);
    const { Truck } = await import('src/fleet/entities/truck.entity');
    expect(repoDe(Truck).findOne.mock.calls[0][0].where).toMatchObject({ id: ID, companyId: 'e1' });
  });

  it('una certificación de un legajo borrado pide recuperar primero el legajo', async () => {
    const { service, repoDe } = armar({ Certification: { id: ID, employeeId: 'emp1', type: 'psicofísico' } });
    await expect(service.restore('certifications', ID, user('hr') as never)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(repoDe(Certification).restore).not.toHaveBeenCalled();
  });

  it('con el legajo vivo, recupera y limpia deletedBy', async () => {
    const { service, repoDe } = armar(
      { Certification: { id: ID, employeeId: 'emp1', type: 'psicofísico' } },
      { Employee: true },
    );
    const res = await service.restore('certifications', ID, user('hr') as never);
    expect(repoDe(Certification).restore).toHaveBeenCalledWith({ id: ID, companyId: 'e1' });
    expect(repoDe(Certification).update).toHaveBeenCalledWith(
      { id: ID, companyId: 'e1' },
      { deletedBy: null, updatedBy: 'u1' },
    );
    expect(repoDe(Employee).exists).toHaveBeenCalled();
    expect(res.label).toBe('Certificación psicofísico');
  });

  it('un plan de mantenimiento respeta el tope del plan', async () => {
    const { service, limits } = armar({ MaintenancePlan: { id: ID, name: 'Service 20.000 km' } });
    await service.restore('maintenance-plans', ID, user('admin') as never);
    expect(limits.assertCanCreate).toHaveBeenCalledWith('e1', 'maintenancePlans');
  });
});
