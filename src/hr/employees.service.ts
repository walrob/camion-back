import { runAsSystem } from 'src/common/tenant/tenant-context';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as bcryptjs from 'bcryptjs';
import { IPaginationOptions, Pagination } from 'nestjs-typeorm-paginate';
import { Employee } from './entities/employee.entity';
import { Driver } from 'src/drivers/entities/driver.entity';
import { DriverStatus } from 'src/common/enums/driverStatus.enum';
import { CreateEmployeeDto } from './dto/create-employee.dto';
import { UpdateEmployeeDto } from './dto/update-employee.dto';
import { GrantAccessDto } from './dto/grant-access.dto';
import { LimitsService } from 'src/plans/limits.service';
import { Role } from 'src/common/enums/role.enum';
import { EmploymentStatus } from 'src/common/enums/employmentStatus.enum';
import { EmploymentMovementType } from 'src/common/enums/employmentMovement.enum';
import { ActiveUserInterface } from 'src/common/interfaces/active-user.interface';
import { UsersService } from 'src/users/users.service';
import { CatalogsService } from 'src/catalogs/catalogs.service';
import { CATALOG } from 'src/catalogs/catalogs.catalog';
import { EmploymentMovementsService } from './employment-movements.service';
import { paginateAndSearch } from 'src/common/utils/paginate-and-search.util';
import { resolveSort } from 'src/common/utils/resolve-sort.util';

// Columnas ordenables (clave del front → columna real).
const EMPLOYEE_SORTABLE: Record<string, string> = {
  lastName: 'lastName',
  firstName: 'firstName',
  documentId: 'documentId',
  position: 'position',
  employmentStatus: 'employmentStatus',
  createdAt: 'createdAt',
};

@Injectable()
export class EmployeesService {
  constructor(
    @InjectRepository(Employee)
    private readonly employeesRepository: Repository<Employee>,
    @InjectRepository(Driver)
    private readonly driversRepository: Repository<Driver>,
    private readonly usersService: UsersService,
    private readonly movementsService: EmploymentMovementsService,
    private readonly catalogsService: CatalogsService,
    private readonly limitsService: LimitsService,
  ) {}

  async create(
    dto: CreateEmployeeDto,
    user: ActiveUserInterface,
  ): Promise<Employee> {
    await this.assertDocumentAvailable(dto.documentId);
    if (dto.position) {
      await this.catalogsService.assertVigente(
        CATALOG.EMPLOYEE_POSITION,
        dto.position,
        'Puesto',
      );
    }

    const { email, password, role, ...employeeData } = dto;
    let userId = dto.userId;

    // El usuario a vincular tiene que ser de la empresa (auditoría 2.8). El
    // repositorio de usuarios filtra por empresa: uno ajeno no se encuentra.
    if (userId && !(await this.usersService.findOneById(userId))) {
      throw new BadRequestException('El usuario no existe.');
    }

    // Alta opcional de la cuenta de acceso. Si ya se pasó un userId, se vincula
    // ese User existente y se ignoran las credenciales.
    if (!userId && email) {
      userId = await this.createAccount(
        dto,
        email,
        password,
        role,
        user.companyId,
      );
    }

    const employee = this.employeesRepository.create({
      ...employeeData,
      userId,
      createdBy: user.id,
    });
    const saved = await this.employeesRepository.save(employee);

    // El ingreso abre el historial laboral: sin este asiento el legajo arranca
    // sin trazabilidad y el estado no se puede recalcular.
    if (dto.hireDate) {
      await this.movementsService.create(
        {
          employeeId: saved.id,
          type: EmploymentMovementType.HIRE,
          startDate: dto.hireDate,
          reason: 'Alta del legajo',
        },
        user,
      );
    }

    await this.ensureDriverProfile(saved, user);
    return saved;
  }

  /**
   * Si el puesto entra a la app como Chofer, el legajo necesita su perfil
   * operativo (Driver): sin él no aparece en /admin/choferes, no se lo puede
   * asignar a un viaje y la app del chofer (`GET /drivers/me`) no lo encuentra.
   * Se crea vacío (licencia y vencimiento se completan después en Choferes).
   * Nunca se borra al cambiar de puesto: los viajes lo referencian.
   */
  private async ensureDriverProfile(
    employee: Employee,
    user: ActiveUserInterface,
  ): Promise<void> {
    if (!employee.position) return;
    const role = (await this.catalogsService.rolDePuesto(
      employee.position,
    )) as Role;
    if (role !== Role.DRIVER) return;

    // `employeeId` es único incluso para filas borradas: si el perfil se dio de
    // baja alguna vez, se restaura en lugar de intentar insertar otro.
    const existing = await this.driversRepository.findOne({
      where: { employeeId: employee.id },
      withDeleted: true,
    });
    if (existing) {
      if (!existing.deletedAt) return;
      await this.driversRepository.restore(existing.id);
      await this.driversRepository.update(existing.id, {
        deletedBy: () => 'NULL',
        status: DriverStatus.ACTIVE,
        updatedBy: user.id,
      });
      return;
    }

    await this.driversRepository.save(
      this.driversRepository.create({
        employeeId: employee.id,
        status: DriverStatus.ACTIVE,
        createdBy: user.id,
      }),
    );
  }

  /**
   * Acceso a la app para un legajo que ya existe.
   *
   * Hasta ahora el acceso sólo se podía crear en el alta: si ahí no se tildaba,
   * el legajo quedaba sin forma de entrar y la única salida era borrarlo y
   * cargarlo de nuevo, perdiendo su historial.
   */
  async grantAccess(
    id: string,
    dto: GrantAccessDto,
    user: ActiveUserInterface,
  ): Promise<Employee> {
    const employee = await this.findOne(id);
    if (employee.userId) {
      throw new ConflictException('Este empleado ya tiene acceso a la app.');
    }

    const userId = await this.createAccount(
      employee,
      dto.email,
      dto.password,
      dto.role,
      user.companyId,
    );
    await this.employeesRepository.update(id, { userId, updatedBy: user.id });
    return this.findOne(id);
  }

  /** Crea el User de acceso con el rol derivado del puesto y devuelve su id. */
  private async createAccount(
    dto: Pick<CreateEmployeeDto, 'firstName' | 'lastName' | 'position' | 'phone'>,
    email: string,
    password: string | undefined,
    role: Role | undefined,
    companyId: string,
  ): Promise<string> {
    if (!password) {
      throw new BadRequestException(
        'Para crear el acceso debe indicar una contraseña.',
      );
    }
    const existing = await runAsSystem(() => this.usersService.findOneByEmail(email));
    if (existing) {
      throw new ConflictException(`Ya existe un usuario con el email ${email}.`);
    }

    // El rol sale del puesto, y el puesto es del catálogo de la empresa: un
    // puesto propio —«Playero»— trae el rol que le asignaron al crearlo
    // (docs/CONFIGURACION.md §5.1).
    const derivedRole =
      role ?? ((await this.catalogsService.rolDePuesto(dto.position)) as Role);
    // Mismo control que una invitación: el plan decide qué roles hay. Sin esto,
    // el alta de un legajo era un atajo para crear un rol que el plan no tiene.
    await this.limitsService.assertRolPermitido(companyId, derivedRole);

    const newUser = await this.usersService.create({
      email,
      name: `${dto.firstName} ${dto.lastName}`,
      password: await bcryptjs.hash(password, 10),
      // El alta la hace RRHH con una contraseña que le entrega en mano: no hay
      // casilla que confirmar para que el empleado pueda entrar.
      emailVerifiedAt: new Date(),
      // La contraseña la eligió RRHH: el empleado la cambia al primer ingreso.
      mustChangePassword: true,
      role: derivedRole,
      phone: dto.phone,
    });
    return newUser.id;
  }

  paginate(
    options: IPaginationOptions,
    search?: string,
    position?: string,
    employmentStatus?: EmploymentStatus,
    withoutDriver?: boolean,
    sortBy?: string,
    order?: string,
  ): Promise<Pagination<Employee>> {
    // Para el selector del alta de chofer: excluir empleados que ya tienen Driver.
    if (withoutDriver) {
      return this.paginateWithoutDriver(
        options,
        search,
        position,
        employmentStatus,
      );
    }

    const sort = resolveSort(sortBy, order, EMPLOYEE_SORTABLE, {
      orderBy: 'lastName',
      order: 'ASC',
    });
    return paginateAndSearch<Employee>(this.employeesRepository, {
      page: Number(options.page),
      limit: Number(options.limit),
      search,
      searchFields: ['firstName', 'lastName', 'documentId', 'phone'],
      relations: ['user'],
      orderBy: sort.orderBy,
      order: sort.order,
      baseWhere: {
        ...(position && { position }),
        ...(employmentStatus && { employmentStatus }),
      },
    });
  }

  /** Empleados que aún NO tienen un perfil de chofer (Driver) asociado. */
  private async paginateWithoutDriver(
    options: IPaginationOptions,
    search?: string,
    position?: string,
    employmentStatus?: EmploymentStatus,
  ): Promise<Pagination<Employee>> {
    const page = Number(options.page);
    const limit = Number(options.limit);

    const qb = this.employeesRepository
      .createQueryBuilder('employee')
      .leftJoinAndSelect('employee.user', 'user')
      .leftJoin(
        Driver,
        'drv',
        'drv.employeeId = employee.id AND drv.deletedAt IS NULL',
      )
      .where('drv.id IS NULL')
      .orderBy('employee.lastName', 'ASC');

    if (position) qb.andWhere('employee.position = :position', { position });
    if (employmentStatus) {
      qb.andWhere('employee.employmentStatus = :employmentStatus', {
        employmentStatus,
      });
    }
    if (search) {
      qb.andWhere(
        '(LOWER(employee.firstName) LIKE LOWER(:s) OR LOWER(employee.lastName) LIKE LOWER(:s) OR LOWER(employee.documentId) LIKE LOWER(:s) OR LOWER(employee.phone) LIKE LOWER(:s))',
        { s: `%${search}%` },
      );
    }

    const total = await qb.getCount();
    const items = await qb.take(limit).skip((page - 1) * limit).getMany();

    return {
      items,
      meta: {
        totalItems: total,
        itemCount: items.length,
        itemsPerPage: limit,
        totalPages: Math.ceil(total / limit),
        currentPage: page,
      },
    } as Pagination<Employee>;
  }

  async findOne(id: string): Promise<Employee> {
    const employee = await this.employeesRepository.findOne({
      where: { id },
      relations: [
        'user',
        'certifications',
        'assignments',
        'assignments.truck',
        'movements',
      ],
    });
    if (!employee) throw new NotFoundException('Empleado no encontrado.');
    return employee;
  }

  async update(
    id: string,
    dto: UpdateEmployeeDto,
    user: ActiveUserInterface,
  ): Promise<Employee> {
    const employee = await this.findOne(id);
    if (dto.documentId && dto.documentId !== employee.documentId) {
      await this.assertDocumentAvailable(dto.documentId);
    }
    if (dto.userId && dto.userId !== employee.userId && !(await this.usersService.findOneById(dto.userId))) {
      throw new BadRequestException('El usuario no existe.');
    }
    const positionChanged =
      dto.position !== undefined && dto.position !== employee.position;
    Object.assign(employee, dto, { updatedBy: user.id });
    const saved = await this.employeesRepository.save(employee);
    // Pasar a un puesto de chofer también le da el perfil operativo.
    if (positionChanged) await this.ensureDriverProfile(saved, user);
    return saved;
  }

  async remove(id: string, user: ActiveUserInterface) {
    const employee = await this.findOne(id);
    employee.deletedBy = user.id;
    await this.employeesRepository.save(employee);
    return this.employeesRepository.softDelete(id);
  }

  private async assertDocumentAvailable(documentId: string) {
    const existing = await this.employeesRepository.findOne({
      where: { documentId },
    });
    if (existing) {
      throw new BadRequestException(
        `Ya existe un empleado con documento ${documentId}.`,
      );
    }
  }
}
