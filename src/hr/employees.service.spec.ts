import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { getRepositoryToken } from '@nestjs/typeorm';
import { EmployeesService } from './employees.service';
import { Employee } from './entities/employee.entity';
import { Driver } from 'src/drivers/entities/driver.entity';
import { UsersService } from 'src/users/users.service';
import { EmploymentMovementsService } from './employment-movements.service';
import { EmployeePosition } from 'src/common/enums/employeePosition.enum';
import { CatalogsService } from 'src/catalogs/catalogs.service';
import { EmploymentMovementType } from 'src/common/enums/employmentMovement.enum';
import { Role } from 'src/common/enums/role.enum';
import { LimitsService } from 'src/plans/limits.service';

const activeUser = { id: 'admin-1', companyId: 'company-test', role: 'admin' };

describe('EmployeesService.create (alta con cuenta opcional)', () => {
  let service: EmployeesService;
  let employeesRepo: { findOne: jest.Mock; create: jest.Mock; save: jest.Mock };
  let driversRepo: {
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    restore: jest.Mock;
    update: jest.Mock;
  };
  let usersService: { findOneByEmail: jest.Mock; findOneById: jest.Mock; create: jest.Mock };
  let movementsService: { create: jest.Mock };

  beforeEach(async () => {
    employeesRepo = {
      findOne: jest.fn().mockResolvedValue(null), // documento disponible
      create: jest.fn().mockImplementation((e) => e),
      save: jest.fn().mockImplementation(async (e) => ({ id: 'emp-1', ...e })),
    };
    driversRepo = {
      findOne: jest.fn().mockResolvedValue(null), // sin perfil previo
      create: jest.fn().mockImplementation((d) => d),
      save: jest.fn().mockImplementation(async (d) => ({ id: 'drv-1', ...d })),
      restore: jest.fn().mockResolvedValue(undefined),
      update: jest.fn().mockResolvedValue(undefined),
    };
    usersService = {
      findOneByEmail: jest.fn().mockResolvedValue(null),
      // El usuario a vincular es de la empresa (el repositorio real filtra).
      findOneById: jest.fn().mockResolvedValue({ id: 'user-existente' }),
      create: jest.fn().mockResolvedValue({ id: 'user-9' }),
    };
    movementsService = { create: jest.fn().mockResolvedValue({ id: 'mov-1' }) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EmployeesService,
        { provide: getRepositoryToken(Employee), useValue: employeesRepo },
        { provide: getRepositoryToken(Driver), useValue: driversRepo },
        { provide: UsersService, useValue: usersService },
        { provide: LimitsService, useValue: { assertRolPermitido: jest.fn() } },
        {
          provide: EmploymentMovementsService,
          useValue: movementsService,
        },
        // El rol ahora sale del catálogo de puestos de la empresa: se simula el
        // mapa de fábrica (mecánico → taller, y chofer para el resto).
        {
          provide: CatalogsService,
          useValue: {
            assertVigente: jest.fn(),
            rolDePuesto: jest.fn(async (p?: string) =>
              p === 'mechanic' ? 'maintenance' : 'driver',
            ),
          },
        },
      ],
    }).compile();

    service = module.get(EmployeesService);
  });

  const base = {
    firstName: 'Juan',
    lastName: 'Gómez',
    documentId: '30123456',
  };

  it('crea la cuenta con el rol derivado del puesto (mecánico → maintenance)', async () => {
    const saved = await service.create(
      {
        ...base,
        position: EmployeePosition.MECHANIC,
        email: 'juan@flota.com',
        password: 'secreto1',
      },
      activeUser,
    );

    expect(usersService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'juan@flota.com',
        name: 'Juan Gómez',
        role: Role.MAINTENANCE,
      }),
    );
    expect(saved.userId).toBe('user-9');
    // No se debe persistir password/role/email como datos del legajo.
    const persisted = employeesRepo.save.mock.calls[0][0];
    expect(persisted.password).toBeUndefined();
    expect(persisted.role).toBeUndefined();
    expect(persisted.email).toBeUndefined();
  });

  it('permite sobreescribir el rol explícitamente', async () => {
    await service.create(
      {
        ...base,
        position: EmployeePosition.OTHER,
        email: 'ana@flota.com',
        password: 'secreto1',
        role: Role.HR,
      },
      activeUser,
    );
    expect(usersService.create).toHaveBeenCalledWith(
      expect.objectContaining({ role: Role.HR }),
    );
  });

  it('rechaza email sin contraseña', async () => {
    await expect(
      service.create({ ...base, email: 'x@flota.com' }, activeUser),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(usersService.create).not.toHaveBeenCalled();
  });

  it('rechaza email ya usado por otro usuario', async () => {
    usersService.findOneByEmail.mockResolvedValue({ id: 'otro' });
    await expect(
      service.create(
        { ...base, email: 'dup@flota.com', password: 'secreto1' },
        activeUser,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(usersService.create).not.toHaveBeenCalled();
  });

  it('vincula un userId existente sin crear cuenta', async () => {
    const saved = await service.create(
      { ...base, userId: 'user-existente' },
      activeUser,
    );
    expect(usersService.create).not.toHaveBeenCalled();
    expect(saved.userId).toBe('user-existente');
  });

  it('rechaza un userId que no es de la empresa (auditoría 2.8)', async () => {
    usersService.findOneById.mockResolvedValue(null);
    await expect(
      service.create({ ...base, userId: 'user-ajeno' }, activeUser),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('crea el legajo sin cuenta cuando no se pasan credenciales', async () => {
    const saved = await service.create({ ...base }, activeUser);
    expect(usersService.create).not.toHaveBeenCalled();
    expect(saved.userId).toBeUndefined();
  });

  it('abre el historial laboral con el movimiento de ingreso', async () => {
    await service.create({ ...base, hireDate: '2024-03-01' }, activeUser);
    expect(movementsService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        employeeId: 'emp-1',
        type: EmploymentMovementType.HIRE,
        startDate: '2024-03-01',
      }),
      activeUser,
    );
  });

  it('no genera movimiento si el alta no trae fecha de ingreso', async () => {
    await service.create({ ...base }, activeUser);
    expect(movementsService.create).not.toHaveBeenCalled();
  });

  // Un puesto que entra a la app como Chofer trae su perfil operativo (Driver)
  // sin pasar por /admin/choferes.
  it('crea el perfil de chofer al dar de alta un empleado con puesto Chofer', async () => {
    await service.create(
      { ...base, position: EmployeePosition.DRIVER },
      activeUser,
    );
    expect(driversRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        employeeId: 'emp-1',
        status: 'active',
        createdBy: 'admin-1',
      }),
    );
  });

  it('no crea perfil de chofer para otros puestos ni sin puesto', async () => {
    await service.create(
      { ...base, position: EmployeePosition.MECHANIC },
      activeUser,
    );
    await service.create({ ...base }, activeUser);
    expect(driversRepo.save).not.toHaveBeenCalled();
  });

  it('restaura el perfil de chofer si estaba dado de baja', async () => {
    driversRepo.findOne.mockResolvedValue({
      id: 'drv-old',
      employeeId: 'emp-1',
      deletedAt: new Date(),
    });
    await service.create(
      { ...base, position: EmployeePosition.DRIVER },
      activeUser,
    );
    expect(driversRepo.restore).toHaveBeenCalledWith('drv-old');
    expect(driversRepo.save).not.toHaveBeenCalled();
  });
});

describe('EmployeesService.update (cambio de puesto)', () => {
  let service: EmployeesService;
  let employeesRepo: { findOne: jest.Mock; save: jest.Mock };
  let driversRepo: { findOne: jest.Mock; create: jest.Mock; save: jest.Mock };

  const existing = {
    id: 'emp-1',
    firstName: 'Juan',
    lastName: 'Gómez',
    documentId: '30123456',
    position: EmployeePosition.MECHANIC,
  };

  beforeEach(async () => {
    employeesRepo = {
      findOne: jest.fn().mockResolvedValue({ ...existing }),
      save: jest.fn().mockImplementation(async (e) => e),
    };
    driversRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation((d) => d),
      save: jest.fn().mockImplementation(async (d) => ({ id: 'drv-1', ...d })),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EmployeesService,
        { provide: getRepositoryToken(Employee), useValue: employeesRepo },
        { provide: getRepositoryToken(Driver), useValue: driversRepo },
        { provide: UsersService, useValue: {} },
        { provide: LimitsService, useValue: {} },
        { provide: EmploymentMovementsService, useValue: {} },
        {
          provide: CatalogsService,
          useValue: {
            rolDePuesto: jest.fn(async (p?: string) =>
              p === 'mechanic' ? 'maintenance' : 'driver',
            ),
          },
        },
      ],
    }).compile();

    service = module.get(EmployeesService);
  });

  it('crea el perfil de chofer cuando el empleado pasa a puesto Chofer', async () => {
    await service.update(
      'emp-1',
      { position: EmployeePosition.DRIVER },
      activeUser,
    );
    expect(driversRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ employeeId: 'emp-1' }),
    );
  });

  it('no toca el perfil si el puesto no cambia', async () => {
    await service.update('emp-1', { phone: '1155550000' }, activeUser);
    expect(driversRepo.findOne).not.toHaveBeenCalled();
    expect(driversRepo.save).not.toHaveBeenCalled();
  });

  it('no duplica el perfil si el empleado ya era chofer', async () => {
    driversRepo.findOne.mockResolvedValue({ id: 'drv-1', employeeId: 'emp-1' });
    await service.update(
      'emp-1',
      { position: EmployeePosition.DRIVER },
      activeUser,
    );
    expect(driversRepo.save).not.toHaveBeenCalled();
  });
});

describe('EmployeesService.grantAccess (acceso para un legajo existente)', () => {
  let service: EmployeesService;
  let employeesRepo: { findOne: jest.Mock; update: jest.Mock };
  let usersService: { findOneByEmail: jest.Mock; create: jest.Mock };
  let limitsService: { assertRolPermitido: jest.Mock };

  const existing = {
    id: 'emp-1',
    firstName: 'Juan',
    lastName: 'Gómez',
    documentId: '30123456',
    position: EmployeePosition.DRIVER,
    phone: '1155550000',
    userId: null as string | null,
  };

  beforeEach(async () => {
    employeesRepo = {
      findOne: jest.fn().mockResolvedValue({ ...existing }),
      update: jest.fn().mockResolvedValue(undefined),
    };
    usersService = {
      findOneByEmail: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'user-9' }),
    };
    limitsService = { assertRolPermitido: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EmployeesService,
        { provide: getRepositoryToken(Employee), useValue: employeesRepo },
        { provide: getRepositoryToken(Driver), useValue: {} },
        { provide: UsersService, useValue: usersService },
        { provide: EmploymentMovementsService, useValue: {} },
        { provide: LimitsService, useValue: limitsService },
        {
          provide: CatalogsService,
          useValue: {
            rolDePuesto: jest.fn(async (p?: string) =>
              p === 'mechanic' ? 'maintenance' : 'driver',
            ),
          },
        },
      ],
    }).compile();

    service = module.get(EmployeesService);
  });

  it('crea la cuenta con el rol del puesto y la vincula al legajo', async () => {
    await service.grantAccess(
      'emp-1',
      { email: 'juan@flota.com', password: 'secreto1' },
      activeUser,
    );

    expect(limitsService.assertRolPermitido).toHaveBeenCalledWith(
      'company-test',
      Role.DRIVER,
    );
    expect(usersService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'juan@flota.com',
        name: 'Juan Gómez',
        role: Role.DRIVER,
        phone: '1155550000',
      }),
    );
    expect(employeesRepo.update).toHaveBeenCalledWith('emp-1', {
      userId: 'user-9',
      updatedBy: 'admin-1',
    });
  });

  it('rechaza un legajo que ya tiene acceso', async () => {
    employeesRepo.findOne.mockResolvedValue({ ...existing, userId: 'user-1' });
    await expect(
      service.grantAccess(
        'emp-1',
        { email: 'juan@flota.com', password: 'secreto1' },
        activeUser,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(usersService.create).not.toHaveBeenCalled();
  });

  it('no crea la cuenta si el plan no permite el rol', async () => {
    limitsService.assertRolPermitido.mockRejectedValue(
      new BadRequestException('ROLE_NOT_IN_PLAN'),
    );
    await expect(
      service.grantAccess(
        'emp-1',
        { email: 'ana@flota.com', password: 'secreto1', role: Role.AUDITOR },
        activeUser,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(usersService.create).not.toHaveBeenCalled();
  });
});
