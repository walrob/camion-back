import { Injectable, Logger } from '@nestjs/common';
import { Readable } from 'stream';
import { DataSource, IsNull, Not } from 'typeorm';
import * as XLSX from 'xlsx';
import { ZipFile } from 'yazl';
import { Company } from 'src/companies/entities/company.entity';
import { User } from 'src/users/entities/user.entity';
import { Settlement } from 'src/settlements/entities/settlement.entity';
import { MaintenanceOrder } from 'src/maintenance/entities/maintenance-order.entity';
import { Attachment } from 'src/common/attachments/entities/attachment.entity';
import { Document } from 'src/documents/entities/document.entity';
import { Certification } from 'src/hr/entities/certification.entity';
import { EmploymentMovement } from 'src/hr/entities/employment-movement.entity';
import { Employee } from 'src/hr/entities/employee.entity';
import { Checklist } from 'src/checklists/entities/checklist.entity';
import { OeaInspection } from 'src/oea/entities/oea-inspection.entity';
import { SettlementsService } from 'src/settlements/settlements.service';
import { MaintenanceService } from 'src/maintenance/maintenance.service';
import { StorageService } from 'src/common/storage/storage.service';
import { EmailService } from 'src/notifications/email/email.service';
import { UsersService } from 'src/users/users.service';
import { runAsCompany } from 'src/common/tenant/tenant-context';
import { neutralizeFormula } from 'src/common/excel/excel.util';
import { ActiveUserInterface } from 'src/common/interfaces/active-user.interface';
import {
  cellValue,
  csvCell,
  EXPORT_FORMAT_VERSION,
  exportTables,
  safeName,
  selectSql,
} from './data-export.specs';

type Row = Record<string, unknown>;

interface Sheet {
  file: string;
  headers: string[];
  rows: unknown[][];
}

/** Lo que se va armando para el LEEME del final. */
interface Summary {
  counts: [string, number][];
  failed: string[];
}

/** Un archivo de S3 a incluir en el ZIP de archivos. */
interface StoredFile {
  path: string;
  key: string;
}

/**
 * "Mis datos" (auditoría 3.4): toda la información de la empresa para
 * llevársela, en dos ZIP que se arman mientras se descargan (nada queda
 * guardado en el servidor).
 *
 * - Datos: una planilla por tabla (Excel y CSV), el equipo, los datos de la
 *   empresa y el PDF de cada liquidación y orden de taller.
 * - Archivos: los originales que se subieron (documentos, certificaciones,
 *   movimientos de RRHH, fotos de legajo, adjuntos de viajes e incidentes y las
 *   firmas de las planillas).
 *
 * Sólo para administradores, no depende del plan y anda con la cuenta
 * bloqueada o dada de baja (ver AccountStatusGuard). El superadmin no puede:
 * no tiene empresa propia y la ficha de soporte no expone datos.
 */
@Injectable()
export class DataExportService {
  private readonly logger = new Logger(DataExportService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly settlements: SettlementsService,
    private readonly maintenance: MaintenanceService,
    private readonly storage: StorageService,
    private readonly email: EmailService,
    private readonly users: UsersService,
  ) {}

  async fileBaseName(user: ActiveUserInterface) {
    const company = await this.company(user.companyId);
    const slug = safeName(company.slug || company.name, 'empresa').replace(/\s+/g, '-');
    return `camionex-${slug}-${new Date().toISOString().slice(0, 10)}`;
  }

  /** Avisa a todos los administradores cada vez que alguien descarga todo. */
  async avisarDescarga(user: ActiveUserInterface): Promise<void> {
    try {
      const [company, quien, destinatarios] = await Promise.all([
        this.company(user.companyId),
        this.dataSource.getRepository(User).findOne({
          where: { id: user.id },
          select: { id: true, name: true, email: true },
        }),
        runAsCompany(user.companyId, () => this.users.adminRecipients(user.companyId)),
      ]);
      const porQuien = quien ? `${quien.name} (${quien.email})` : 'Un administrador';
      for (const to of destinatarios) {
        await this.email.sendDataExportDone(to, {
          empresa: company.name,
          porQuien,
          fecha: new Date(),
        });
      }
    } catch (error) {
      this.logger.warn(`No se pudo avisar la descarga de datos: ${String(error)}`);
    }
  }

  private company(companyId: string) {
    return this.dataSource.getRepository(Company).findOneByOrFail({ id: companyId });
  }

  // ── Datos ────────────────────────────────────────────────────────────────

  dataZip(user: ActiveUserInterface): Readable {
    const zip = new ZipFile();
    const summary: Summary = { counts: [], failed: [] };
    const companyId = user.companyId;

    const addSheet = (sheet: Sheet) => {
      summary.counts.push([sheet.file, sheet.rows.length]);
      zip.addBuffer(xlsx(sheet), `excel/${sheet.file}.xlsx`);
      zip.addBuffer(csv(sheet), `csv/${sheet.file}.csv`);
    };

    // Las planillas se leen antes de empezar a escribir (son livianas); los
    // PDF se generan de a uno, cuando el ZIP llega a cada uno.
    const ready = (async () => {
      addSheet(await this.companySheet(companyId));
      addSheet(await this.teamSheet(companyId));
      for (const table of exportTables(this.dataSource)) {
        const rows = await this.dataSource.query<Row[]>(selectSql(table), [companyId]);
        addSheet({
          file: table.file,
          headers: table.columns.map((c) => c.name),
          rows: rows.map((r) => table.columns.map((c) => cellValue(r[c.name], c.boolean))),
        });
      }

      const settlements = await this.dataSource.getRepository(Settlement).find({
        where: { companyId },
        select: { id: true },
        order: { createdAt: 'ASC' },
      });
      for (const s of settlements) {
        this.lazyPdf(zip, `pdf/liquidaciones/liquidacion-${s.id.slice(0, 8)}.pdf`, summary, () =>
          runAsCompany(companyId, () => this.settlements.pdfBuffer(s.id)).then((r) => r.buffer),
        );
      }
      const orders = await this.dataSource.getRepository(MaintenanceOrder).find({
        where: { companyId },
        select: { id: true },
        order: { createdAt: 'ASC' },
      });
      for (const o of orders) {
        this.lazyPdf(zip, `pdf/ordenes-de-taller/orden-${o.id.slice(0, 8)}.pdf`, summary, () =>
          runAsCompany(companyId, () => this.maintenance.buildOrderPdf(o.id)),
        );
      }
      summary.counts.push(
        ['pdf/liquidaciones', settlements.length],
        ['pdf/ordenes-de-taller', orders.length],
      );

      // El LEEME va último: para cuando se escribe ya se sabe qué PDF fallaron.
      zip.addReadStreamLazy('LEEME.txt', (cb) => cb(null, Readable.from([readme(summary)])));
      zip.end();
    })();

    ready.catch((error: unknown) => {
      this.logger.error(`Exportación de datos interrumpida (${companyId}): ${String(error)}`);
      (zip.outputStream as Readable).destroy(error as Error);
    });
    return zip.outputStream as Readable;
  }

  /** Un PDF que se genera recién cuando el ZIP llega a él. Si falla, queda en el LEEME. */
  private lazyPdf(zip: ZipFile, path: string, summary: Summary, render: () => Promise<Buffer>) {
    zip.addReadStreamLazy(path, { compress: false }, (cb) => {
      render()
        .then((buffer) => cb(null, Readable.from([buffer])))
        .catch((error: unknown) => {
          summary.failed.push(path);
          this.logger.warn(`No se pudo generar ${path}: ${String(error)}`);
          cb(null, Readable.from([Buffer.alloc(0)]));
        });
    });
  }

  private async companySheet(companyId: string): Promise<Sheet> {
    const c = await this.company(companyId);
    const headers = [
      'name',
      'cuit',
      'phone',
      'address',
      'city',
      'state',
      'invoiceName',
      'invoiceCuit',
      'invoiceEmail',
      'invoiceTaxCondition',
      'invoiceAddress',
      'logoUrl',
      'primaryColor',
      'createdAt',
    ];
    const record = c as unknown as Row;
    return { file: 'empresa', headers, rows: [headers.map((h) => cellValue(record[h]))] };
  }

  private async teamSheet(companyId: string): Promise<Sheet> {
    const users = await this.dataSource.getRepository(User).find({
      where: { companyId },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        role: true,
        blocked: true,
        isActive: true,
        lastConnection: true,
        createdAt: true,
      },
      order: { createdAt: 'ASC' },
    });
    return {
      file: 'equipo',
      headers: ['id', 'nombre', 'email', 'telefono', 'rol', 'bloqueado', 'activo', 'ultimoIngreso', 'desde'],
      rows: users.map((u) => [
        u.id,
        u.name,
        u.email,
        u.phone ?? null,
        u.role,
        !!u.blocked,
        !!u.isActive,
        u.lastConnection ?? null,
        u.createdAt,
      ]),
    };
  }

  // ── Archivos ─────────────────────────────────────────────────────────────

  async filesZip(user: ActiveUserInterface): Promise<Readable> {
    const companyId = user.companyId;
    const zip = new ZipFile();
    const summary: Summary = { counts: [], failed: [] };
    const ds = this.dataSource;
    const conArchivo = <T>(column: string) => ({ companyId, [column]: Not(IsNull()) }) as T;

    // Las claves de S3 son `select: false` en varias entidades: se piden a mano.
    const [attachments, documents, certifications, movements, employees, checklists, oea] =
      await Promise.all([
        ds.getRepository(Attachment).find({
          where: { companyId },
          select: { id: true, entityType: true, entityId: true, s3Key: true },
          order: { createdAt: 'ASC' },
        }),
        ds.getRepository(Document).find({
          where: conArchivo('fileKey'),
          select: { id: true, ownerType: true, category: true, fileKey: true },
          order: { createdAt: 'ASC' },
        }),
        ds.getRepository(Certification).find({
          where: conArchivo('fileKey'),
          select: { id: true, employeeId: true, type: true, fileKey: true },
          order: { createdAt: 'ASC' },
        }),
        ds.getRepository(EmploymentMovement).find({
          where: conArchivo('fileKey'),
          select: { id: true, employeeId: true, type: true, fileKey: true },
          order: { createdAt: 'ASC' },
        }),
        ds.getRepository(Employee).find({
          where: conArchivo('photoKey'),
          select: { id: true, photoKey: true },
        }),
        ds.getRepository(Checklist).find({
          where: conArchivo('signatureKey'),
          select: { id: true, signatureKey: true },
        }),
        ds.getRepository(OeaInspection).find({
          where: conArchivo('signatureKey'),
          select: { id: true, signatureKey: true },
        }),
      ]);

    const files: [string, StoredFile[]][] = [
      [
        'adjuntos',
        attachments.map((a) => ({
          path: `adjuntos/${safeName(a.entityType)}/${a.entityId}/${a.id}`,
          key: a.s3Key,
        })),
      ],
      [
        'documentos',
        documents.map((d) => ({
          path: `documentos/${safeName(String(d.ownerType))}/${safeName(d.category ?? 'sin-categoria')}-${d.id}`,
          key: d.fileKey,
        })),
      ],
      [
        'rrhh/certificaciones',
        certifications.map((c) => ({
          path: `rrhh/certificaciones/${c.employeeId}/${safeName(c.type ?? 'certificacion')}-${c.id}`,
          key: c.fileKey,
        })),
      ],
      [
        'rrhh/movimientos',
        movements.map((m) => ({
          path: `rrhh/movimientos/${m.employeeId}/${safeName(String(m.type))}-${m.id}`,
          key: m.fileKey,
        })),
      ],
      ['rrhh/fotos', employees.map((e) => ({ path: `rrhh/fotos/${e.id}`, key: e.photoKey }))],
      [
        'firmas/checklists',
        checklists.map((c) => ({ path: `firmas/checklists/${c.id}`, key: c.signatureKey })),
      ],
      ['firmas/oea', oea.map((o) => ({ path: `firmas/oea/${o.id}`, key: o.signatureKey }))],
    ];

    for (const [folder, list] of files) {
      // El id va en el nombre: es el que relaciona cada archivo con su fila
      // en las planillas del ZIP de datos.
      for (const f of list) this.lazyFile(zip, f.path + extensionOf(f.key), f.key, summary);
      summary.counts.push([folder, list.length]);
    }
    zip.addReadStreamLazy('LEEME.txt', (cb) => cb(null, Readable.from([readme(summary, true)])));
    zip.end();
    return zip.outputStream as Readable;
  }

  /** Un archivo de S3 que se baja recién cuando el ZIP llega a él. */
  private lazyFile(zip: ZipFile, path: string, key: string, summary: Summary) {
    zip.addReadStreamLazy(path, { compress: false }, (cb) => {
      this.storage
        .getFileBuffer(key)
        .then((buffer) => cb(null, Readable.from([buffer])))
        .catch((error: unknown) => {
          summary.failed.push(path);
          this.logger.warn(`No se pudo leer ${path}: ${String(error)}`);
          cb(null, Readable.from([Buffer.alloc(0)]));
        });
    });
  }
}

/** Extensión del archivo según su clave en S3 (".pdf", ".jpg"…), o nada. */
export function extensionOf(key: string): string {
  const name = key.slice(key.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot).toLowerCase() : '';
  return /^\.[a-z0-9]{1,5}$/.test(ext) ? ext : '';
}

function xlsx(sheet: Sheet): Buffer {
  const book = XLSX.utils.book_new();
  const rows = sheet.rows.map((row) => row.map((v) => (typeof v === 'string' ? neutralizeFormula(v) : v)));
  const ws = XLSX.utils.aoa_to_sheet([sheet.headers, ...rows], { cellDates: true });
  XLSX.utils.book_append_sheet(book, ws, sheet.file.slice(0, 31));
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

/** CSV UTF-8 con BOM (Excel lo abre con tildes) y separador coma. */
function csv(sheet: Sheet): Buffer {
  const lines = [sheet.headers, ...sheet.rows].map((row) => row.map(csvCell).join(','));
  return Buffer.concat([UTF8_BOM, Buffer.from(`${lines.join('\r\n')}\r\n`, 'utf8')]);
}

function readme(summary: Summary, files = false): string {
  const lines = [
    files ? 'CamioNex · Archivos de la empresa' : 'CamioNex · Datos de la empresa',
    `Generado: ${new Date().toISOString()} · Formato ${EXPORT_FORMAT_VERSION}`,
    '',
    files
      ? 'Los archivos originales que se subieron: documentos, certificaciones y movimientos de RRHH, fotos de legajo, adjuntos (de viajes, incidentes, checklists…) y las firmas de las planillas. Cada nombre lleva el id del registro, que es el mismo de las planillas del ZIP de datos.'
      : 'Cada tabla está en excel/ y en csv/ (UTF-8, separado por comas). Los ids relacionan las tablas entre sí (por ejemplo, truckId de un viaje es el id de camiones). En pdf/ está cada liquidación y cada orden de taller. Lo borrado no se incluye.',
    '',
    'Contenido:',
    ...summary.counts.map(([name, count]) => `  ${name}: ${count}`),
  ];
  if (summary.failed.length) {
    lines.push(
      '',
      'No se pudieron incluir (quedan vacíos en el ZIP):',
      ...summary.failed.map((f) => `  ${f}`),
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}
