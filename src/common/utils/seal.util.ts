import { createHash } from 'crypto';

/**
 * Sello de integridad de las planillas firmadas (auditoría 3.3).
 *
 * Al firmar se guarda un SHA-256 de lo que el chofer firmó. Si después alguien
 * cambia una respuesta, la firma o la fecha directo en la base —por fuera de
 * la API, que ya no deja editar lo firmado—, el sello no coincide y se ve.
 *
 * Entra sólo lo que define la planilla en el momento de la firma: la
 * validación posterior de Tráfico (resultado, quién validó) cambia por diseño
 * y queda en sus propias columnas y en el audit log.
 *
 * `version` permite cambiar la fórmula sin invalidar sellos viejos: cada
 * planilla se verifica con la versión con la que se selló.
 */
export const SEAL_VERSION = 1;

/** Fecha en segundos: MySQL guarda `timestamp` sin milisegundos. */
const fecha = (value: Date | string | null | undefined): string =>
  value ? new Date(Math.floor(new Date(value).getTime() / 1000) * 1000).toISOString() : '';

/** Decimales que MySQL devuelve como texto ("-34.603700"). */
const coord = (value: number | string | null | undefined): string =>
  value === null || value === undefined || value === '' ? '' : Number(value).toFixed(6);

const texto = (value: unknown): string => (value === null || value === undefined ? '' : String(value));

/** JSON con claves ordenadas: el mismo contenido da siempre el mismo texto. */
function canonico(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonico).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonico(obj[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Orden por código de carácter, no localeCompare: no depende del idioma del servidor. */
const porTexto = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const sha256 = (payload: unknown) =>
  createHash('sha256').update(canonico(payload), 'utf8').digest('hex');

// ── Checklists ─────────────────────────────────────────────────────────────

export interface ChecklistSealFields {
  id: string;
  companyId: string;
  tripId: string;
  truckId: string;
  trailerId?: string | null;
  driverId: string;
  templateCode?: string | null;
  templateRevision?: string | null;
  hasCompanion?: boolean | null;
  notes?: string | null;
  lat?: number | string | null;
  lng?: number | string | null;
  signatureKey?: string | null;
  signedAt?: Date | string | null;
  items?: { key: string; label: string; answer?: unknown; status?: unknown; notes?: string | null }[];
  companions?: { fullName?: string | null; document?: string | null; relationship?: string | null }[];
}

export function checklistSeal(c: ChecklistSealFields, _version = SEAL_VERSION): string {
  return sha256({
    v: 1,
    id: c.id,
    companyId: c.companyId,
    tripId: texto(c.tripId),
    truckId: texto(c.truckId),
    trailerId: texto(c.trailerId),
    driverId: texto(c.driverId),
    templateCode: texto(c.templateCode),
    templateRevision: texto(c.templateRevision),
    hasCompanion: c.hasCompanion ? 1 : 0,
    notes: texto(c.notes),
    lat: coord(c.lat),
    lng: coord(c.lng),
    signatureKey: texto(c.signatureKey),
    signedAt: fecha(c.signedAt),
    items: [...(c.items ?? [])]
      .sort((a, b) => porTexto(texto(a.key), texto(b.key)))
      .map((i) => ({
        key: texto(i.key),
        label: texto(i.label),
        answer: texto(i.answer),
        status: texto(i.status),
        notes: texto(i.notes),
      })),
    companions: [...(c.companions ?? [])]
      .map((p) => ({
        fullName: texto(p.fullName),
        document: texto(p.document),
        relationship: texto(p.relationship),
      }))
      .sort((a, b) => porTexto(canonico(a), canonico(b))),
  });
}

// ── Planillas OEA ──────────────────────────────────────────────────────────

export interface OeaSealFields {
  id: string;
  companyId: string;
  tripId?: string | null;
  truckId?: string | null;
  trailerId?: string | null;
  driverId?: string | null;
  tripNumber?: string | null;
  origin?: string | null;
  destination?: string | null;
  cargoDescription?: string | null;
  cargoWeightKg?: number | string | null;
  customsSealNumber?: string | null;
  securitySealNumber?: string | null;
  driverDocument?: string | null;
  driverLicense?: string | null;
  result?: string | null;
  lat?: number | string | null;
  lng?: number | string | null;
  inspectedAt?: Date | string | null;
  signatureKey?: string | null;
  signedAt?: Date | string | null;
  notes?: string | null;
  items?: { key: string; section?: string | null; label?: string | null; status?: unknown; notes?: string | null }[];
}

export function oeaSeal(o: OeaSealFields, _version = SEAL_VERSION): string {
  return sha256({
    v: 1,
    id: o.id,
    companyId: o.companyId,
    tripId: texto(o.tripId),
    truckId: texto(o.truckId),
    trailerId: texto(o.trailerId),
    driverId: texto(o.driverId),
    tripNumber: texto(o.tripNumber),
    origin: texto(o.origin),
    destination: texto(o.destination),
    cargoDescription: texto(o.cargoDescription),
    cargoWeightKg: o.cargoWeightKg === null || o.cargoWeightKg === undefined ? '' : String(Number(o.cargoWeightKg)),
    customsSealNumber: texto(o.customsSealNumber),
    securitySealNumber: texto(o.securitySealNumber),
    driverDocument: texto(o.driverDocument),
    driverLicense: texto(o.driverLicense),
    // El resultado de la OEA se fija al firmar y después no cambia.
    result: texto(o.result),
    lat: coord(o.lat),
    lng: coord(o.lng),
    inspectedAt: fecha(o.inspectedAt),
    signatureKey: texto(o.signatureKey),
    signedAt: fecha(o.signedAt),
    notes: texto(o.notes),
    items: [...(o.items ?? [])]
      .sort((a, b) => porTexto(texto(a.key), texto(b.key)))
      .map((i) => ({
        key: texto(i.key),
        section: texto(i.section),
        label: texto(i.label),
        status: texto(i.status),
        notes: texto(i.notes),
      })),
  });
}

/** Estado del sello para mostrar: sin sellar (firmada antes del sello), válido o alterado. */
export interface SealStatus {
  sellado: boolean;
  valido: boolean | null;
  hash: string | null;
  version: number | null;
}

export function sealStatus(guardado: string | null | undefined, version: number | null | undefined, actual: string): SealStatus {
  if (!guardado) return { sellado: false, valido: null, hash: null, version: null };
  return { sellado: true, valido: guardado === actual, hash: guardado, version: version ?? SEAL_VERSION };
}
