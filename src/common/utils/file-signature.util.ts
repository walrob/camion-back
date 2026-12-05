/**
 * Tipo real de un archivo subido, por sus primeros bytes ("magic bytes").
 *
 * El mimetype y la extensión los manda el cliente y se pueden falsear: no se
 * usan para decidir qué se guarda ni con qué Content-Type se sirve (auditoría
 * 2.5). La extensión de la key en S3 sale del tipo detectado, no del nombre.
 * Portado de Aturna y DataHilo, con los formatos de CamioNex (fotos, PDF, y
 * audio y video para la evidencia de incidentes).
 */
export interface FileKind {
  mime: string;
  ext: string;
}

/** Qué acepta cada subida. */
export type FileCategory = 'imagen' | 'documento' | 'evidencia';

const IMAGENES = ['image/jpeg', 'image/png', 'image/webp'];
const PDF = ['application/pdf'];
const AUDIO = ['audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/wav', 'audio/webm'];
const VIDEO = ['video/mp4', 'video/quicktime', 'video/webm', 'video/3gpp'];

export const ALLOWED_MIMES: Record<FileCategory, string[]> = {
  // Logo, avatar: se muestran en la app.
  imagen: IMAGENES,
  // Documentos, certificaciones, movimientos de RRHH, comprobantes.
  documento: [...IMAGENES, ...PDF],
  // Adjuntos de incidentes y checklists: fotos, firmas, audios y videos.
  evidencia: [...IMAGENES, ...PDF, ...AUDIO, ...VIDEO],
};

const MENSAJE: Record<FileCategory, string> = {
  imagen: 'El archivo tiene que ser una imagen JPG, PNG o WEBP.',
  documento: 'El archivo tiene que ser una imagen (JPG, PNG o WEBP) o un PDF.',
  evidencia: 'El archivo tiene que ser una foto, un PDF, un audio o un video.',
};

export const fileCategoryMessage = (category: FileCategory) => MENSAJE[category];

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/webm': 'weba',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'video/3gpp': '3gp',
};

const startsWith = (buf: Buffer, bytes: number[], offset = 0) =>
  buf.length >= offset + bytes.length && bytes.every((b, i) => buf[offset + i] === b);
const ascii = (buf: Buffer, start: number, end: number) =>
  buf.subarray(start, end).toString('latin1');

/**
 * Reconoce el tipo por contenido. `declaredMime` sólo desempata contenedores
 * que sirven para audio y para video (WebM, MP4, 3GP): nunca habilita un tipo
 * que el contenido no respalde.
 */
export function detectFileKind(buf: Buffer, declaredMime = ''): FileKind | null {
  if (!buf?.length) return null;
  const kind = (mime: string): FileKind => ({ mime, ext: EXT[mime] });
  const declaraAudio = declaredMime.toLowerCase().startsWith('audio/');

  if (startsWith(buf, [0xff, 0xd8, 0xff])) return kind('image/jpeg');
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return kind('image/png');
  if (ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 12) === 'WEBP') return kind('image/webp');
  // El PDF admite basura antes de la cabecera: se busca en el primer KB.
  if (buf.subarray(0, 1024).includes('%PDF-')) return kind('application/pdf');

  if (ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 12) === 'WAVE') return kind('audio/wav');
  if (ascii(buf, 0, 4) === 'OggS') return kind('audio/ogg');
  if (ascii(buf, 0, 3) === 'ID3') return kind('audio/mpeg');
  // ADTS (AAC crudo) y MPEG audio sin etiqueta ID3.
  if (buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xf6) === 0xf0) return kind('audio/aac');
  if (buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return kind('audio/mpeg');

  // Matroska / WebM: lo que graba MediaRecorder en Chrome y Android.
  if (startsWith(buf, [0x1a, 0x45, 0xdf, 0xa3])) {
    return kind(declaraAudio ? 'audio/webm' : 'video/webm');
  }

  // Familia ISO (MP4, MOV, M4A, 3GP): "ftyp" en el byte 4.
  if (ascii(buf, 4, 8) === 'ftyp') {
    const brand = ascii(buf, 8, 12);
    if (brand === 'M4A ' || brand === 'M4B ') return kind('audio/mp4');
    if (brand === 'qt  ') return kind('video/quicktime');
    if (brand.startsWith('3g')) return kind(declaraAudio ? 'audio/mp4' : 'video/3gpp');
    return kind(declaraAudio ? 'audio/mp4' : 'video/mp4');
  }

  return null;
}

/**
 * Tipo aceptado para la categoría, o null si no se puede guardar. SVG, HTML y
 * ejecutables nunca se reconocen, así que nunca pasan.
 */
export function acceptedFileKind(
  buf: Buffer,
  category: FileCategory,
  declaredMime = '',
): FileKind | null {
  const kind = detectFileKind(buf, declaredMime);
  return kind && ALLOWED_MIMES[category].includes(kind.mime) ? kind : null;
}
