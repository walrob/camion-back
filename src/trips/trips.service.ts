import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, SelectQueryBuilder } from 'typeorm';
import { IPaginationOptions, Pagination } from 'nestjs-typeorm-paginate';
import * as XLSX from 'xlsx';
import { safeJsonToSheet } from 'src/common/excel/excel.util';
import { assertExportSize } from 'src/common/excel';
import {
  PdfReport,
  dateOnly,
  dateTime,
  number as num,
} from 'src/common/pdf/pdf-report.util';
import { PdfCompanyService } from 'src/common/pdf/pdf-company.service';
import { Trip } from './entities/trip.entity';
import { CreateTripDto } from './dto/create-trip.dto';
import { UpdateTripDto } from './dto/update-trip.dto';
import { StartTripDto } from './dto/start-trip.dto';
import { FinishTripDto } from './dto/finish-trip.dto';
import { TripStatus } from 'src/common/enums/tripStatus.enum';
import { TruckStatus } from 'src/common/enums/truckStatus.enum';
import { DriverStatus } from 'src/common/enums/driverStatus.enum';
import { ActiveUserInterface } from 'src/common/interfaces/active-user.interface';
import { paginateAndSearch } from 'src/common/utils/paginate-and-search.util';
import { resolveSort } from 'src/common/utils/resolve-sort.util';
import { EmploymentStatus } from 'src/common/enums/employmentStatus.enum';
import { TrucksService } from 'src/fleet/trucks.service';
import { DriversService } from 'src/drivers/drivers.service';
import { ChecklistsService } from 'src/checklists/checklists.service';
import { EmploymentMovementsService } from 'src/hr/employment-movements.service';
import { AlertsService } from 'src/alerts/alerts.service';
import { SequencesService } from 'src/common/sequences/sequences.service';
import { SequenceKey } from 'src/common/entities/company-sequence.entity';
import { Driver } from 'src/drivers/entities/driver.entity';
import { Trailer } from 'src/fleet/entities/trailer.entity';
import { Settlement } from 'src/settlements/entities/settlement.entity';
import { BillingStatus } from 'src/common/enums/billing.enum';
import { assertNoCerrado } from 'src/common/utils/registro-cerrado.util';
import { OeaService } from 'src/oea/oea.service';
import { DocumentsService } from 'src/documents/documents.service';
import { SettingsService } from 'src/settings/settings.service';
import { SETTING } from 'src/settings/settings.catalog';
import { CatalogsService } from 'src/catalogs/catalogs.service';
import { CATALOG } from 'src/catalogs/catalogs.catalog';
import { CurrenciesService } from 'src/currencies/currencies.service';
import { DocumentOwnerType } from 'src/common/enums/document.enum';

/** Normaliza una fecha a 'YYYY-MM-DD', que es como se guardan las del legajo. */
const toDateStr = (value: string | Date | undefined): string | undefined => {
  if (!value) return undefined;
  if (typeof value === 'string') return value.slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
};

/** Día anterior a una fecha 'YYYY-MM-DD'. */
const previousDay = (date: string): string => {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() - 1);
  return toDateStr(d)!;
};

const TRIP_STATUS_LABELS: Record<string, string> = {
  [TripStatus.ASSIGNED]: 'Asignado',
  [TripStatus.IN_PROGRESS]: 'En curso',
  [TripStatus.FINISHED]: 'Finalizado',
  [TripStatus.CANCELED]: 'Cancelado',
};

// Columnas por las que se permite ordenar (clave del front → columna/alias real).
const TRIP_SORTABLE: Record<string, string> = {
  code: 'code',
  origin: 'origin',
  destination: 'destination',
  'truck.plate': 'truck.plate',
  status: 'status',
  plannedStartAt: 'plannedStartAt',
  createdAt: 'createdAt',
};

@Injectable()
export class TripsService {
  constructor(
    @InjectRepository(Trip)
    private readonly tripsRepository: Repository<Trip>,
    @InjectRepository(Trailer)
    private readonly trailersRepository: Repository<Trailer>,
    // Sólo para saber si el viaje ya se rindió. Va por repositorio y no por
    // `SettlementsService` porque liquidaciones ya depende de viajes: inyectar
    // el servicio armaría un ciclo entre los dos módulos.
    @InjectRepository(Settlement)
    private readonly settlementsRepository: Repository<Settlement>,
    private readonly trucksService: TrucksService,
    private readonly driversService: DriversService,
    private readonly checklistsService: ChecklistsService,
    private readonly movementsService: EmploymentMovementsService,
    private readonly alertsService: AlertsService,
    private readonly sequences: SequencesService,
    private readonly oeaService: OeaService,
    private readonly documentsService: DocumentsService,
    private readonly settings: SettingsService,
    private readonly pdfCompany: PdfCompanyService,
    private readonly catalogsService: CatalogsService,
    private readonly currenciesService: CurrenciesService,
  ) {}

  async create(dto: CreateTripDto, user: ActiveUserInterface): Promise<Trip> {
    const { closeLeave, ...tripData } = dto;
    // El viaje pertenece a la misma empresa que el chofer asignado. A partir de
    // la fase 2 la empresa va a viajar en el token y esto se lee de `user`.
    const driver = await this.assertDriverAvailable(
      dto.driverId,
      dto.plannedStartAt,
      closeLeave,
      user,
    );

    // Una unidad en modo inactivo factura al 30 % justamente porque NO opera
    // (MODELO-COMERCIAL §2.3). Si se le pudiera asignar un viaje, el modo
    // inactivo pasaría a ser un descuento encubierto.
    await this.assertUnidadesFacturables(dto.truckId, dto.trailerId);

    // Configurable: hay empresas que no dejan salir una unidad con un papel
    // vencido y otras que prefieren el aviso y resolverlo en la ruta. Con el
    // ajuste apagado —el default— el sistema sigue avisando por alerta.
    await this.assertDocumentacionVigente(dto, driver.id);

    await this.assertClasificacionVigente(dto.classification);
    await this.assertViajeInternacional(dto);

    const trip = this.tripsRepository.create({
      ...tripData,
      companyId: driver.companyId,
      code: await this.generateCode(driver.companyId),
      createdBy: user.id,
    });
    return this.tripsRepository.save(trip);
  }

  paginate(
    options: IPaginationOptions,
    filters: {
      search?: string;
      status?: TripStatus;
      truckId?: string;
      driverId?: string;
      from?: string;
      to?: string;
      sortBy?: string;
      order?: string;
      /** Sólo los demorados: en curso y con la llegada planificada ya pasada. */
      delayed?: boolean;
    },
  ): Promise<Pagination<Trip>> {
    const { orderBy, order } = resolveSort(
      filters.sortBy,
      filters.order,
      TRIP_SORTABLE,
      { orderBy: 'plannedStartAt', order: 'DESC' },
    );
    return paginateAndSearch<Trip>(this.tripsRepository, {
      page: Number(options.page),
      limit: Number(options.limit),
      search: filters.search,
      searchFields: ['code', 'origin', 'destination'],
      orderBy,
      order,
      dateField: 'plannedStartAt',
      from: filters.from,
      // Fin de día para que el rango incluya los viajes creados en la fecha `to`.
      to: filters.to ? `${filters.to} 23:59:59.999` : undefined,
      relations: ['truck', 'driver', 'driver.employee', 'trailer'],
      baseWhere: {
        ...(filters.status && { status: filters.status }),
        ...(filters.truckId && { truckId: filters.truckId }),
        ...(filters.driverId && { driverId: filters.driverId }),
      },
      extraWhere: filters.delayed
        ? (qb) => this.soloDemorados(qb, 'entity')
        : undefined,
    });
  }

  async findOne(id: string): Promise<Trip> {
    const trip = await this.tripsRepository.findOne({
      where: { id },
      relations: ['truck', 'driver', 'driver.employee', 'trailer'],
    });
    if (!trip) throw new NotFoundException('Viaje no encontrado.');
    return trip;
  }

  // ───────── Exportaciones ─────────

  private driverName(trip: Trip): string {
    const emp = trip.driver?.employee;
    return emp ? `${emp.firstName} ${emp.lastName}` : '-';
  }

  /**
   * Mismo criterio que el contador «viajes demorados» del panel
   * (`DashboardService.delayedTrips`): si cambia uno, cambia el otro.
   */
  private soloDemorados(qb: SelectQueryBuilder<Trip>, alias: string) {
    qb.andWhere(`${alias}.status = :demoradoStatus`, {
      demoradoStatus: TripStatus.IN_PROGRESS,
    })
      .andWhere(`${alias}.plannedEndAt IS NOT NULL`)
      .andWhere(`${alias}.plannedEndAt < :ahora`, { ahora: new Date() });
  }

  /** Listado completo (sin paginar) que respeta los mismos filtros del listado. */
  private filteredTrips(filters: {
    search?: string;
    status?: TripStatus;
    truckId?: string;
    driverId?: string;
    from?: string;
    to?: string;
    sortBy?: string;
    order?: string;
    delayed?: boolean;
  }): Promise<Trip[]> {
    const { orderBy, order } = resolveSort(
      filters.sortBy,
      filters.order,
      TRIP_SORTABLE,
      { orderBy: 'plannedStartAt', order: 'DESC' },
    );
    const qb = this.tripsRepository
      .createQueryBuilder('trip')
      .leftJoinAndSelect('trip.truck', 'truck')
      .leftJoinAndSelect('trip.trailer', 'trailer')
      .leftJoinAndSelect('trip.driver', 'driver')
      .leftJoinAndSelect('driver.employee', 'employee');

    if (filters.status) qb.andWhere('trip.status = :status', { status: filters.status });
    if (filters.delayed) this.soloDemorados(qb, 'trip');
    if (filters.truckId) qb.andWhere('trip.truckId = :truckId', { truckId: filters.truckId });
    if (filters.driverId) qb.andWhere('trip.driverId = :driverId', { driverId: filters.driverId });
    if (filters.from) qb.andWhere('trip.plannedStartAt >= :from', { from: filters.from });
    if (filters.to) qb.andWhere('trip.plannedStartAt <= :to', { to: `${filters.to} 23:59:59.999` });
    if (filters.search) {
      qb.andWhere(
        '(LOWER(trip.code) LIKE LOWER(:s) OR LOWER(trip.origin) LIKE LOWER(:s) OR LOWER(trip.destination) LIKE LOWER(:s))',
        { s: `%${filters.search}%` },
      );
    }
    return qb.orderBy(`trip.${orderBy}`, order as 'ASC' | 'DESC').getMany();
  }

  async exportXlsx(filters: {
    search?: string;
    status?: TripStatus;
    truckId?: string;
    driverId?: string;
    from?: string;
    to?: string;
    sortBy?: string;
    order?: string;
    delayed?: boolean;
  }): Promise<Buffer> {
    const trips = await this.filteredTrips(filters);
    // Tope de filas: sin esto un histórico de años se arma entero en memoria y
    // tira abajo el proceso. El error le pide al usuario acotar el período, que
    // es un filtro que la tabla ya tiene.
    assertExportSize(trips.length);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      safeJsonToSheet(
        trips.map((t) => ({
          Codigo: t.code,
          Estado: TRIP_STATUS_LABELS[t.status] ?? t.status,
          Origen: t.origin,
          Destino: t.destination,
          Camion: t.truck?.plate ?? '-',
          Acoplado: t.trailer?.plate ?? '-',
          Chofer: this.driverName(t),
          'Documento chofer': t.driver?.employee?.documentId ?? '-',
          'Salida planificada': dateTime(t.plannedStartAt),
          'Llegada planificada': dateTime(t.plannedEndAt),
          'Salida real': dateTime(t.startedAt),
          'Llegada real': dateTime(t.finishedAt),
          'Distancia (km)': t.distanceKm != null ? Number(t.distanceKm) : '',
          Carga: t.cargoDescription ?? '',
          Notas: t.notes ?? '',
        })),
      ),
      'Viajes',
    );
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  }

  /** Hoja de ruta imprimible del viaje (comprobante para el chofer). */
  async buildRouteSheetPdf(id: string): Promise<Buffer> {
    const trip = await this.findOne(id);
    const emp = trip.driver?.employee;
    const truck = trip.truck;
    const trailer = trip.trailer;

    const report = new PdfReport({
      company: await this.pdfCompany.encabezado(),
      title: 'Hoja de ruta',
      docId: trip.code,
      subtitle: `${trip.origin} → ${trip.destination}`,
      badge: {
        text: TRIP_STATUS_LABELS[trip.status] ?? trip.status,
        tone:
          trip.status === TripStatus.CANCELED
            ? 'danger'
            : trip.status === TripStatus.FINISHED
              ? 'ok'
              : 'neutral',
      },
      dataDateLabel: 'Salida planificada',
      dataDate: trip.plannedStartAt ?? null,
    });

    report.section('Datos del viaje', 0).fields([
      { label: 'Código', value: trip.code },
      { label: 'Estado', value: TRIP_STATUS_LABELS[trip.status] ?? trip.status },
      { label: 'Origen', value: trip.origin },
      { label: 'Destino', value: trip.destination },
      { label: 'Salida planificada', value: dateTime(trip.plannedStartAt) },
      { label: 'Llegada planificada', value: dateTime(trip.plannedEndAt) },
      { label: 'Salida real', value: dateTime(trip.startedAt) },
      { label: 'Llegada real', value: dateTime(trip.finishedAt) },
      { label: 'Carga', value: trip.cargoDescription },
    ]);

    report.section('Chofer y unidad').fields([
      { label: 'Chofer', value: this.driverName(trip) },
      { label: 'Documento', value: emp?.documentId },
      { label: 'Teléfono', value: emp?.phone },
      { label: 'Licencia N°', value: trip.driver?.licenseNumber },
      { label: 'Categoría', value: trip.driver?.licenseType },
      { label: 'Vencimiento licencia', value: dateOnly(trip.driver?.licenseExpiry) },
      {
        label: 'Camión',
        value: truck
          ? [truck.plate, truck.internalNumber && `(int. ${truck.internalNumber})`]
              .filter(Boolean)
              .join(' ')
          : '-',
      },
      {
        label: 'Marca / Modelo',
        value: truck ? [truck.brand, truck.model, truck.year].filter(Boolean).join(' ') : '-',
      },
      {
        label: 'Acoplado',
        value: trailer ? `${trailer.plate}${trailer.type ? ` - ${trailer.type}` : ''}` : '-',
      },
    ]);

    if (trip.notes) {
      report.section('Observaciones').paragraph(trip.notes, { muted: true });
    }

    report.signatures(['Firma del chofer', 'Despacho / Administración']);
    return report.finish();
  }

  async findMine(userId: string, status?: TripStatus): Promise<Trip[]> {
    const driver = await this.driversService.findByUserId(userId);
    return this.tripsRepository.find({
      where: { driverId: driver.id, ...(status && { status }) },
      relations: ['truck', 'trailer'],
      order: { createdAt: 'DESC' },
    });
  }

  /** Detalle de un viaje propio del chofer (verifica pertenencia). */
  findOneForDriver(id: string, user: ActiveUserInterface): Promise<Trip> {
    return this.assertOwnedByDriver(id, user);
  }

  async update(
    id: string,
    dto: UpdateTripDto,
    user: ActiveUserInterface,
  ): Promise<Trip> {
    const trip = await this.findOne(id);
    if (trip.status !== TripStatus.ASSIGNED) {
      throw new BadRequestException(
        'Solo se puede editar un viaje en estado asignado.',
      );
    }

    await this.assertClasificacionVigente(dto.classification);
    await this.assertViajeInternacional(dto);

    const { closeLeave, ...tripData } = dto;
    // Revalidar solo si cambia el chofer o la fecha de inicio; el resto de los
    // campos no afecta la disponibilidad.
    if (dto.driverId || dto.plannedStartAt) {
      await this.assertDriverAvailable(
        dto.driverId ?? trip.driverId,
        dto.plannedStartAt ?? trip.plannedStartAt,
        closeLeave,
        user,
      );
    }

    Object.assign(trip, tripData, { updatedBy: user.id });
    return this.tripsRepository.save(trip);
  }

  /**
   * Un chofer no puede salir de viaje si su legajo no se lo permite en la fecha
   * de inicio prevista.
   *
   * - Baja y suspensión bloquean siempre: se resuelven en RRHH, no acá.
   * - La licencia bloquea salvo que venga `closeLeave`, que la finaliza el día
   *   anterior al viaje. En cualquier caso queda una alerta para RRHH.
   * - Si el viaje arranca después de que termina la licencia, se permite pero
   *   igual se avisa, porque hoy el chofer no está disponible.
   */
  private async assertDriverAvailable(
    driverId: string,
    plannedStartAt: string | Date | undefined,
    closeLeave: boolean | undefined,
    user: ActiveUserInterface,
  ): Promise<Driver> {
    const driver = await this.driversService.findOne(driverId);
    const employee = driver.employee;
    // Legajos viejos sin historial no bloquean nada.
    if (!employee) return driver;

    const startDate = toDateStr(plannedStartAt) ?? toDateStr(new Date())!;
    const name = `${employee.firstName} ${employee.lastName}`;
    const { status, movement } = await this.movementsService.statusAt(
      employee.id,
      startDate,
    );

    if (status === EmploymentStatus.TERMINATED) {
      throw new BadRequestException(
        `${name} está dado de baja${movement ? ` desde el ${movement.startDate}` : ''}. No se le pueden asignar viajes.`,
      );
    }

    if (status === EmploymentStatus.SUSPENDED) {
      const until = movement?.endDate
        ? `hasta el ${movement.endDate}`
        : 'sin fecha de fin';
      throw new BadRequestException(
        `${name} está suspendido ${until}. La suspensión debe levantarse desde RRHH antes de asignarle un viaje.`,
      );
    }

    if (status === EmploymentStatus.ON_LEAVE && movement) {
      const until = movement.endDate
        ? `hasta el ${movement.endDate}`
        : 'sin fecha de fin definida';

      if (!closeLeave) {
        throw new BadRequestException(
          `${name} está de licencia ${until}. Reprogramá el viaje para después de esa fecha o confirmá la finalización de la licencia.`,
        );
      }

      const closeDate = previousDay(startDate);
      if (closeDate < movement.startDate) {
        throw new BadRequestException(
          `La licencia de ${name} empieza el ${movement.startDate}, el mismo día del viaje o después. Si se cargó por error, eliminala desde RRHH.`,
        );
      }

      await this.movementsService.closeAt(movement.id, closeDate, user);
      await this.alertsService.createFromLeaveAssignment({
        employeeId: employee.id,
        employeeName: name,
        leaveUntil: movement.endDate,
        tripStart: startDate,
        closed: true,
      });
      return driver;
    }

    // El viaje arranca después de la licencia, pero hoy sigue sin estar
    // disponible: se permite y se avisa.
    const current = await this.movementsService.statusAt(employee.id);
    if (current.status === EmploymentStatus.ON_LEAVE && current.movement) {
      await this.alertsService.createFromLeaveAssignment({
        employeeId: employee.id,
        employeeName: name,
        leaveUntil: current.movement.endDate,
        tripStart: startDate,
        closed: false,
      });
    }

    return driver;
  }

  async start(
    id: string,
    dto: StartTripDto,
    user: ActiveUserInterface,
  ): Promise<Trip> {
    const trip = await this.assertOwnedByDriver(id, user);
    if (trip.status !== TripStatus.ASSIGNED) {
      throw new BadRequestException('El viaje ya fue iniciado o finalizado.');
    }

    // Qué se exige antes de salir lo decide la empresa (docs/CONFIGURACION.md
    // §4.2). El default del checklist es `true`, que es lo que el sistema hacía
    // antes de que esto fuera configurable: nadie se entera del cambio salvo
    // que decida apagarlo.
    if (await this.settings.getBoolean(SETTING.TRIP_REQUIRE_CHECKLIST)) {
      const approved = await this.checklistsService.isApprovedForTrip(id);
      if (!approved) {
        throw new BadRequestException(
          'Debe completar y firmar el checklist pre-viaje antes de iniciar.',
        );
      }
    }

    if (await this.settings.getBoolean(SETTING.TRIP_REQUIRE_OEA)) {
      const conforme = await this.oeaService.isConformeForTrip(id);
      if (!conforme) {
        throw new BadRequestException(
          'Debe completar y firmar la planilla OEA del viaje antes de iniciar.',
        );
      }
    }

    trip.status = TripStatus.IN_PROGRESS;
    trip.startedAt = new Date();
    trip.startOdometerKm = dto.startOdometerKm;
    trip.updatedBy = user.id;
    const saved = await this.tripsRepository.save(trip);

    await this.trucksService.update(
      trip.truckId,
      { status: TruckStatus.ON_TRIP },
      user,
    );
    await this.driversService.update(
      trip.driverId,
      { status: DriverStatus.ON_TRIP },
      user,
    );

    return saved;
  }

  async finish(
    id: string,
    dto: FinishTripDto,
    user: ActiveUserInterface,
  ): Promise<Trip> {
    const trip = await this.assertOwnedByDriver(id, user);
    if (trip.status !== TripStatus.IN_PROGRESS) {
      throw new BadRequestException('El viaje no está en curso.');
    }
    if (
      trip.startOdometerKm != null &&
      dto.endOdometerKm < trip.startOdometerKm
    ) {
      throw new BadRequestException(
        'El odómetro final no puede ser menor al inicial.',
      );
    }

    trip.status = TripStatus.FINISHED;
    trip.finishedAt = new Date();
    trip.endOdometerKm = dto.endOdometerKm;
    if (trip.startOdometerKm != null) {
      trip.distanceKm = dto.endOdometerKm - trip.startOdometerKm;
    }
    trip.updatedBy = user.id;
    const saved = await this.tripsRepository.save(trip);

    // Actualizar odómetro del camión y liberar camión + chofer.
    await this.trucksService.updateOdometer(
      trip.truckId,
      { currentOdometerKm: dto.endOdometerKm },
      user,
    );
    await this.trucksService.update(
      trip.truckId,
      { status: TruckStatus.AVAILABLE },
      user,
    );
    await this.driversService.update(
      trip.driverId,
      { status: DriverStatus.ACTIVE },
      user,
    );

    return saved;
  }

  async cancel(id: string, user: ActiveUserInterface): Promise<Trip> {
    const trip = await this.findOne(id);
    if (trip.status === TripStatus.FINISHED) {
      throw new BadRequestException(
        'No se puede cancelar un viaje finalizado.',
      );
    }
    trip.status = TripStatus.CANCELED;
    trip.updatedBy = user.id;
    // Liberar recursos si estaba en curso.
    if (trip.startedAt) {
      await this.trucksService.update(
        trip.truckId,
        { status: TruckStatus.AVAILABLE },
        user,
      );
      await this.driversService.update(
        trip.driverId,
        { status: DriverStatus.ACTIVE },
        user,
      );
    }
    return this.tripsRepository.save(trip);
  }

  /**
   * Baja lógica de un viaje.
   *
   * Sólo se puede dar de baja lo que todavía no pasó: un viaje asignado que se
   * cargó por error, o uno cancelado. El que está en curso o terminado **es el
   * registro de lo que hizo la unidad** —de ahí salen los kilómetros, los
   * gastos, la liquidación del chofer y lo que se le muestra a un inspector—,
   * así que se cancela, no se borra.
   */
  async remove(id: string, user: ActiveUserInterface) {
    const trip = await this.findOne(id);
    assertNoCerrado(
      trip.status === TripStatus.IN_PROGRESS ||
        trip.status === TripStatus.FINISHED,
      'Un viaje en curso o finalizado no se elimina. Si no se hizo, cancelalo: ' +
        'el registro tiene que quedar.',
    );
    assertNoCerrado(
      await this.tieneLiquidacion(id),
      'El viaje tiene una liquidación asociada y no puede eliminarse.',
    );
    trip.deletedBy = user.id;
    await this.tripsRepository.save(trip);
    return this.tripsRepository.softDelete(id);
  }

  /** ¿Hay una liquidación viva para este viaje? */
  private async tieneLiquidacion(tripId: string): Promise<boolean> {
    const settlement = await this.settlementsRepository.findOne({
      where: { tripId },
    });
    return !!settlement;
  }

  /** Verifica que el viaje pertenezca al chofer autenticado. */
  private async assertOwnedByDriver(
    id: string,
    user: ActiveUserInterface,
  ): Promise<Trip> {
    const trip = await this.findOne(id);
    const driver = await this.driversService.findByUserId(user.id);
    if (trip.driverId !== driver.id) {
      throw new ForbiddenException('Este viaje no está asignado a usted.');
    }
    return trip;
  }

  /**
   * Correlativo por empresa. Antes se calculaba con `count()`, que con
   * multi-empresa habría mezclado numeraciones y que además repetía códigos
   * cuando había bajas lógicas o dos altas simultáneas.
   */
  /**
   * Rechaza asignar un viaje a una unidad que no está activa a los efectos de
   * la facturación.
   *
   * El mensaje nombra la unidad y explica cómo destrabarlo: un bloqueo sin
   * salida clara termina en un llamado a soporte.
   */
  private async assertUnidadesFacturables(
    truckId?: string,
    trailerId?: string,
  ): Promise<void> {
    if (truckId) {
      const truck = await this.trucksService.findOne(truckId);
      if (truck && truck.billingStatus !== BillingStatus.ACTIVE) {
        throw new BadRequestException(
          `El camión ${truck.plate} está fuera de servicio y no puede recibir ` +
            'viajes. Reactivalo desde Flota para volver a operarlo.',
        );
      }
    }

    if (trailerId) {
      const trailer = await this.trailersRepository.findOne({
        where: { id: trailerId },
      });
      if (trailer && trailer.billingStatus !== BillingStatus.ACTIVE) {
        throw new BadRequestException(
          `El acoplado ${trailer.plate} está fuera de servicio y no puede ` +
            'asignarse. Reactivalo desde Flota para volver a operarlo.',
        );
      }
    }
  }

  private async generateCode(companyId: string): Promise<string> {
    const prefijo = await this.settings.getString(SETTING.TRIP_CODE_PREFIX);
    return this.sequences.nextCode(companyId, SequenceKey.TRIP, prefijo);
  }

  /**
   * Bloquea la asignación si la unidad, el acoplado o el chofer tienen algún
   * documento vencido, cuando la empresa lo pidió.
   *
   * El mensaje nombra a quién le falta el papel: «no se puede asignar» sin decir
   * cuál obliga a salir a buscarlo por todo el sistema.
   */
  /**
   * La clasificación de ruta sale del catálogo de la empresa. Se valida acá y
   * no con un `@IsEnum` en el DTO porque el conjunto de valores lo define cada
   * empresa: «Ida Brasil» existe para una y no para otra.
   */
  private async assertClasificacionVigente(classification?: string) {
    if (!classification) return;
    await this.catalogsService.assertVigente(
      CATALOG.TRIP_CLASSIFICATION,
      classification,
      'Clasificación de viaje',
    );
  }

  /**
   * El país de destino y la moneda del viaje sólo existen si la empresa hace
   * viajes internacionales (docs/CONFIGURACION.md §7.6).
   *
   * Se rechaza en vez de ignorarlos en silencio: un país guardado en una
   * empresa que tiene la función apagada no se ve en ninguna pantalla, y
   * descubrirlo son horas de mirar por qué el dato «no se guardó».
   *
   * La moneda se valida contra las que la empresa tiene habilitadas: una que no
   * está habilitada no tiene cotización, y la bitácora la propondría en cada
   * gasto para después no poder convertir ninguno.
   */
  private async assertViajeInternacional(dto: CreateTripDto | UpdateTripDto) {
    if (dto.destinationCountry == null && dto.currency == null) return;

    if (!(await this.settings.getBoolean(SETTING.TRIP_INTERNATIONAL))) {
      throw new BadRequestException(
        'Tu empresa no tiene habilitados los viajes internacionales. ' +
          'Activalos en Configuración para cargar país de destino y moneda del viaje.',
      );
    }

    if (dto.currency) {
      const activas = await this.currenciesService.activas();
      if (!activas.some((c) => c.code === dto.currency)) {
        throw new BadRequestException(
          `La moneda ${dto.currency} no está habilitada. ` +
            `Habilitala en Configuración antes de usarla en un viaje.`,
        );
      }
    }
  }

  private async assertDocumentacionVigente(
    dto: CreateTripDto,
    driverId: string,
  ): Promise<void> {
    if (!(await this.settings.getBoolean(SETTING.TRIP_BLOCK_ON_EXPIRED_DOCS))) {
      return;
    }

    const aRevisar: { tipo: DocumentOwnerType; id: string; nombre: string }[] = [
      { tipo: DocumentOwnerType.TRUCK, id: dto.truckId, nombre: 'el camión' },
      { tipo: DocumentOwnerType.DRIVER, id: driverId, nombre: 'el chofer' },
    ];
    if (dto.trailerId) {
      aRevisar.push({
        tipo: DocumentOwnerType.TRAILER,
        id: dto.trailerId,
        nombre: 'el acoplado',
      });
    }

    for (const { tipo, id, nombre } of aRevisar) {
      const vencidos = await this.documentsService.expiredFor(tipo, id);
      if (vencidos.length) {
        const detalle = vencidos.map((d) => d.category).join(', ');
        throw new BadRequestException(
          `No se puede asignar el viaje: ${nombre} tiene documentación vencida (${detalle}).`,
        );
      }
    }
  }
}
