import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, In, IsNull, Not, ObjectLiteral, Repository } from 'typeorm';
import { Role } from 'src/common/enums/role.enum';
import { ActiveUserInterface } from 'src/common/interfaces/active-user.interface';
import { Truck } from 'src/fleet/entities/truck.entity';
import { Trailer } from 'src/fleet/entities/trailer.entity';
import { Fleet } from 'src/fleet/entities/fleet.entity';
import { Driver } from 'src/drivers/entities/driver.entity';
import { Employee } from 'src/hr/entities/employee.entity';
import { Certification } from 'src/hr/entities/certification.entity';
import { EmploymentMovement } from 'src/hr/entities/employment-movement.entity';
import { Document } from 'src/documents/entities/document.entity';
import { MaintenancePlan } from 'src/maintenance/entities/maintenance-plan.entity';
import { Trip } from 'src/trips/entities/trip.entity';
import { FuelRecord } from 'src/fuel/entities/fuel-record.entity';
import { User } from 'src/users/entities/user.entity';
import { LimitsService } from 'src/plans/limits.service';

export const TRASH_KINDS = [
  'trucks',
  'trailers',
  'fleets',
  'drivers',
  'employees',
  'certifications',
  'movements',
  'documents',
  'maintenance-plans',
  'trips',
  'fuel',
] as const;
export type TrashKind = (typeof TRASH_KINDS)[number];

/** Cuántos borrados se muestran por tipo, los más recientes. */
const LIMIT_PER_KIND = 200;

interface TrashableRow extends ObjectLiteral {
  id: string;
  companyId: string;
  deletedAt: Date | null;
  deletedBy: string | null;
}

type Row = Record<string, any>;

interface KindSpec {
  entity: new () => TrashableRow;
  /** Quien puede borrarlo (mismos roles que el DELETE) puede recuperarlo. */
  roles: Role[];
  relations: string[];
  label: (row: Row) => string;
  detail: (row: Row) => string | null;
  /**
   * Registro del que depende (el legajo de una certificación, por ejemplo):
   * si también está borrado, primero hay que recuperar ése.
   */
  parent?: (row: Row) => { entity: new () => TrashableRow; id: string | null; nombre: string } | null;
}

const fullName = (e?: { firstName?: string; lastName?: string } | null) =>
  e ? `${e.firstName ?? ''} ${e.lastName ?? ''}`.trim() : null;
const fecha = (v: unknown) => (v ? new Date(v as string).toLocaleDateString('es-AR') : null);
const legajo = (row: Row) => ({ entity: Employee, id: row.employeeId as string, nombre: 'el legajo' });

const SPECS: Record<TrashKind, KindSpec> = {
  trucks: {
    entity: Truck,
    roles: [Role.ADMIN, Role.MANAGER],
    relations: [],
    label: (r) => `Camión ${r.plate}`,
    detail: (r) => [r.brand, r.model].filter(Boolean).join(' ') || null,
  },
  trailers: {
    entity: Trailer,
    roles: [Role.ADMIN, Role.MANAGER],
    relations: [],
    label: (r) => `Acoplado ${r.plate}`,
    detail: (r) => r.type ?? null,
  },
  fleets: {
    entity: Fleet,
    roles: [Role.ADMIN, Role.MANAGER],
    relations: [],
    label: (r) => `Flota ${r.name}`,
    detail: (r) => r.code ?? null,
  },
  drivers: {
    entity: Driver,
    roles: [Role.ADMIN, Role.DISPATCHER],
    relations: ['employee'],
    label: (r) => `Chofer ${fullName(r.employee) ?? ''}`.trim(),
    detail: (r) => (r.licenseNumber ? `Licencia ${r.licenseNumber}` : null),
    parent: legajo,
  },
  employees: {
    entity: Employee,
    roles: [Role.ADMIN, Role.HR],
    relations: [],
    label: (r) => `Legajo ${fullName(r)}`,
    detail: (r) => r.position ?? null,
  },
  certifications: {
    entity: Certification,
    roles: [Role.ADMIN, Role.HR],
    relations: ['employee'],
    label: (r) => `Certificación ${r.type}`,
    detail: (r) => fullName(r.employee),
    parent: legajo,
  },
  movements: {
    entity: EmploymentMovement,
    roles: [Role.ADMIN, Role.HR],
    relations: ['employee'],
    label: (r) => `Movimiento ${r.type}`,
    detail: (r) => [fullName(r.employee), fecha(r.startDate)].filter(Boolean).join(' · ') || null,
    parent: legajo,
  },
  documents: {
    entity: Document,
    roles: [Role.ADMIN, Role.MAINTENANCE, Role.DISPATCHER],
    relations: [],
    label: (r) => `Documento ${r.category}`,
    detail: (r) => (r.number ? `N° ${r.number}` : null),
  },
  'maintenance-plans': {
    entity: MaintenancePlan,
    roles: [Role.ADMIN, Role.MAINTENANCE],
    relations: ['truck'],
    label: (r) => `Plan de mantenimiento ${r.name}`,
    detail: (r) => (r.truck?.plate ? `Camión ${r.truck.plate}` : null),
    parent: (r) => (r.truckId ? { entity: Truck, id: r.truckId, nombre: 'el camión' } : null),
  },
  trips: {
    entity: Trip,
    roles: [Role.ADMIN, Role.DISPATCHER],
    relations: [],
    label: (r) => `Viaje ${r.code}`,
    detail: (r) => [r.origin, r.destination].filter(Boolean).join(' → ') || null,
  },
  fuel: {
    entity: FuelRecord,
    roles: [Role.ADMIN, Role.MANAGER],
    relations: ['truck'],
    label: (r) => `Carga de combustible ${Number(r.liters)} l`,
    detail: (r) => [r.truck?.plate, fecha(r.occurredAt)].filter(Boolean).join(' · ') || null,
  },
};

/**
 * Papelera (auditoría 3.3, G4): lo borrado de la empresa y su recuperación.
 * El borrado es lógico (`deletedAt`), así que recuperar es limpiar esa marca.
 *
 * - Cada usuario ve y recupera sólo los tipos que su rol puede borrar.
 * - Las restricciones de unicidad (patente, código, documento) incluyen a los
 *   borrados, así que recuperar no choca con un alta posterior; si igual
 *   chocara, se responde 409 en vez de un 500.
 * - Lo que depende de otro registro borrado (una certificación de un legajo
 *   borrado) no se recupera solo: primero el padre.
 * - Los planes de mantenimiento respetan el tope del plan.
 * - Cada recuperación queda en el audit log (interceptor global, POST).
 */
@Injectable()
export class TrashService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly limits: LimitsService,
  ) {}

  kindsFor(user: ActiveUserInterface): TrashKind[] {
    return TRASH_KINDS.filter((kind) => SPECS[kind].roles.includes(user.role as Role));
  }

  async list(user: ActiveUserInterface) {
    const kinds = this.kindsFor(user);
    const groups = await Promise.all(
      kinds.map(async (kind) => {
        const rows = await this.repo(kind).find({
          where: { companyId: user.companyId, deletedAt: Not(IsNull()) },
          relations: SPECS[kind].relations,
          withDeleted: true,
          order: { deletedAt: 'DESC' },
          take: LIMIT_PER_KIND,
        });
        return rows.map((row) => ({ kind, row }));
      }),
    );
    const flat = groups.flat();

    const userIds = [...new Set(flat.map(({ row }) => row.deletedBy).filter((id): id is string => !!id))];
    const users = userIds.length
      ? await this.dataSource.getRepository(User).find({
          where: { id: In(userIds), companyId: user.companyId },
          select: { id: true, name: true },
          withDeleted: true,
        })
      : [];
    const nameById = new Map(users.map((u) => [u.id, u.name]));

    return {
      kinds,
      items: flat
        .map(({ kind, row }) => ({
          kind,
          id: row.id,
          label: SPECS[kind].label(row),
          detail: SPECS[kind].detail(row),
          deletedAt: row.deletedAt,
          deletedByName: row.deletedBy ? (nameById.get(row.deletedBy) ?? null) : null,
        }))
        .sort((a, b) => new Date(b.deletedAt!).getTime() - new Date(a.deletedAt!).getTime()),
    };
  }

  async restore(kind: TrashKind, id: string, user: ActiveUserInterface) {
    const spec = SPECS[kind];
    if (!spec.roles.includes(user.role as Role)) {
      throw new ForbiddenException('No tenés permiso para recuperar esto.');
    }
    const repo = this.repo(kind);
    const where = { id, companyId: user.companyId };
    const row = await repo.findOne({
      where: { ...where, deletedAt: Not(IsNull()) },
      relations: spec.relations,
      withDeleted: true,
    });
    if (!row) throw new NotFoundException('No está en la papelera.');

    const parent = spec.parent?.(row);
    if (parent?.id) {
      const vivo = await this.dataSource
        .getRepository(parent.entity)
        .exists({ where: { id: parent.id, companyId: user.companyId } });
      if (!vivo) {
        throw new BadRequestException(`Primero recuperá ${parent.nombre} del que depende.`);
      }
    }
    if (kind === 'maintenance-plans') {
      await this.limits.assertCanCreate(user.companyId, 'maintenancePlans');
    }

    try {
      await repo.restore(where);
    } catch (error: any) {
      if (error?.code === 'ER_DUP_ENTRY') {
        throw new ConflictException('Ya existe otro registro con los mismos datos: no se puede recuperar.');
      }
      throw error;
    }
    await repo.update(where, { deletedBy: null, updatedBy: user.id } as never);
    const label = spec.label(row);
    return { kind, id, label, message: `${label}: recuperado.` };
  }

  private repo(kind: TrashKind): Repository<TrashableRow> {
    return this.dataSource.getRepository(SPECS[kind].entity);
  }
}
