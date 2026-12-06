import { Injectable, Logger } from '@nestjs/common';
import { ISendMailOptions, MailerService } from '@nestjs-modules/mailer';

/**
 * Escapa texto cargado por usuarios (nombres de empresa, de personas) antes de
 * meterlo en el HTML de un email: sin esto, un nombre con etiquetas arma links
 * o formularios dentro de un correo que sale firmado por CamioNex.
 */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Fecha y hora de Argentina para los avisos de seguridad. */
const fechaHora = (fecha: Date) =>
  fecha.toLocaleString('es-AR', {
    timeZone: 'America/Argentina/Buenos_Aires',
    dateStyle: 'short',
    timeStyle: 'short',
  });

// ───────────────────────────── Identidad visual ─────────────────────────────
//
// Los mismos tokens que el tema del front (`theme/LightTheme.ts`): el correo es
// la continuación de la aplicación y tiene que reconocerse como tal. Un mail que
// no se parece al producto se lee como phishing justo cuando pide un clic.

const MARCA = {
  primario: '#2563EB',
  degradeDesde: '#1D8BE6',
  degradeHasta: '#13CBC8',
  texto: '#0F172A',
  cuerpo: '#334155',
  secundario: '#64748B',
  borde: '#E2E8F0',
  lienzo: '#F1F5F9',
  superficie: '#FFFFFF',
  suave: '#F8FAFC',
} as const;

const FUENTE =
  "'Plus Jakarta Sans', 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

/** Tono del mail: pinta la etiqueta de contexto y los recuadros de aviso. */
export type TonoEmail = 'info' | 'exito' | 'alerta' | 'peligro';

const TONOS: Record<TonoEmail, { color: string; fondo: string }> = {
  info: { color: '#1D4ED8', fondo: '#E8EEFD' },
  exito: { color: '#15803D', fondo: '#E7F6EC' },
  alerta: { color: '#B45309', fondo: '#FEF3E2' },
  peligro: { color: '#B91C1C', fondo: '#FBEAEA' },
};

/** Estilos de párrafo: cuerpo principal y texto de apoyo. */
const P = `margin: 0 0 16px; font-family: ${FUENTE}; font-size: 16px; line-height: 1.6; color: ${MARCA.cuerpo};`;
const P2 = `margin: 0 0 16px; font-family: ${FUENTE}; font-size: 14px; line-height: 1.6; color: ${MARCA.secundario};`;

/**
 * Versión en texto plano del mail. Los clientes que no muestran HTML (y los
 * filtros de spam, que desconfían de los correos que sólo traen HTML) la usan.
 */
export function htmlATexto(html: string): string {
  return html
    .replace(/<head[\s\S]*?<\/head>/gi, '')
    .replace(/<div[^>]*data-preheader[^>]*>[\s\S]*?<\/div>/gi, '')
    .replace(/<img[^>]*\balt="([^"]*)"[^>]*>/gi, '$1')
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, url, texto) => {
      const t = texto.replace(/<[^>]+>/g, '').trim();
      return t && t !== url ? `${t} (${url})` : url;
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|h1|h2|tr|div)>/gi, '\n')
    .replace(/<\/td>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&zwnj;/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);

  constructor(private readonly mailerService: MailerService) {}

  /**
   * Única salida de correo del sistema.
   *
   * Con `EMAIL_ENABLED=false` no manda nada y deja constancia en el log. Existe
   * por los tests de integración: el alta de una empresa y cada invitación
   * disparan un envío real, así que sin este interruptor la suite abre una
   * conexión SMTP por caso —lenta, dependiente de la red y capaz de mandarle un
   * correo a una dirección de verdad si alguien la usa como dato de prueba—.
   *
   * Se apaga sólo con el valor exacto `false`: una variable sin definir deja el
   * correo andando, que es lo que hace falta en desarrollo y en producción.
   *
   * Si el mail trae HTML y no trae texto, se le agrega la versión en texto plano.
   */
  private async despachar(opciones: ISendMailOptions): Promise<void> {
    if (process.env.EMAIL_ENABLED === 'false') {
      this.logger.log(
        `[EMAIL_ENABLED=false] No se envía "${opciones.subject}" a ${String(opciones.to)}.`,
      );
      return;
    }

    const conTexto =
      typeof opciones.html === 'string' && !opciones.text
        ? { ...opciones, text: htmlATexto(opciones.html) }
        : opciones;

    await this.mailerService.sendMail(conTexto);
  }

  async sendEmail(to: string, subject: string, html: string) {
    await this.despachar({ to, subject, html });
  }

  // ───────────────────────────── Plantilla ──────────────────────────────────

  private get front(): string {
    return process.env.FRONT_URL ?? '';
  }

  /**
   * De dónde salen las imágenes del mail. Por defecto el propio front; se puede
   * apuntar a otro origen con `EMAIL_ASSETS_URL` (por ejemplo, para que los
   * mails mandados desde desarrollo muestren el logo publicado en producción,
   * ya que un `localhost` no lo puede abrir nadie desde su casilla).
   */
  private get assets(): string {
    return process.env.EMAIL_ASSETS_URL || this.front;
  }

  /**
   * Cuerpo común de todos los mails.
   *
   * Los del ciclo comercial (emisión, aviso de vencimiento, pago recibido, mora
   * y bloqueo), los del alta (verificación, invitación) y los de seguridad
   * comparten maquetado a propósito: son la misma conversación con el cliente,
   * y que uno se vea distinto lo hace parecer phishing justo cuando se le está
   * pidiendo que haga clic o que pague.
   *
   * Maquetado con tablas y estilos en línea: es lo único que respetan a la vez
   * Gmail, Outlook (que dibuja con el motor de Word) y Apple Mail.
   */
  private plantilla(params: {
    titulo: string;
    cuerpo: string;
    /** Tono del mail. Por defecto, `info`. */
    tono?: TonoEmail;
    /** Etiqueta de contexto arriba del título: "Facturación", "Seguridad"… */
    etiqueta?: string;
    /**
     * Texto que muestra la bandeja de entrada al lado del asunto. Sin esto el
     * cliente de correo toma lo primero que encuentra (a veces, el texto
     * alternativo del logo).
     */
    preheader?: string;
    cta?: { texto: string; url: string };
    /**
     * Repite el enlace del botón en texto, para copiar y pegar. Para los mails
     * en los que el botón es la única salida (confirmar el correo, restablecer
     * la contraseña, aceptar una invitación): algunos clientes corporativos
     * bloquean los botones y la persona queda trabada.
     */
    enlaceAlternativo?: boolean;
    /** Quién firma. Por defecto, "Equipo CamioNex". */
    firma?: string;
    /** HTML chico al pie, fuera de la tarjeta (por ejemplo, el link de baja). */
    pie?: string;
    /** HTML entre el botón y la firma. */
    despuesDelBoton?: string;
  }): string {
    const tono = TONOS[params.tono ?? 'info'];

    const etiqueta = params.etiqueta
      ? `<tr><td style="padding: 0 0 12px;">
          <span style="display: inline-block; padding: 4px 10px; border-radius: 999px; background-color: ${tono.fondo}; color: ${tono.color}; font-family: ${FUENTE}; font-size: 12px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase;">${params.etiqueta}</span>
        </td></tr>`
      : '';

    const boton = params.cta
      ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin: 8px 0 24px;">
          <tr>
            <td align="center" bgcolor="${MARCA.primario}" style="border-radius: 10px; background-color: ${MARCA.primario};">
              <a href="${params.cta.url}" target="_blank" style="display: inline-block; padding: 14px 28px; font-family: ${FUENTE}; font-size: 16px; font-weight: 700; line-height: 1; color: #ffffff; text-decoration: none; border-radius: 10px;">${params.cta.texto}</a>
            </td>
          </tr>
        </table>`
      : '';

    const alternativo =
      params.cta && params.enlaceAlternativo
        ? `<p style="margin: 0 0 24px; font-family: ${FUENTE}; font-size: 13px; line-height: 1.5; color: ${MARCA.secundario};">
            ¿El botón no funciona? Copiá y pegá este enlace en el navegador:<br />
            <a href="${params.cta.url}" style="color: ${MARCA.primario}; word-break: break-all;">${params.cta.url}</a>
          </p>`
        : '';

    const pie = params.pie
      ? `<p style="margin: 12px 0 0; font-family: ${FUENTE}; font-size: 12px; line-height: 1.5; color: ${MARCA.secundario};">${params.pie}</p>`
      : '';

    // El preheader va oculto y relleno con espacios de ancho cero: si no, la
    // bandeja completa la vista previa con el texto que siga en el cuerpo.
    const preheader = params.preheader
      ? `<div data-preheader style="display: none; max-height: 0; overflow: hidden; mso-hide: all; font-size: 1px; line-height: 1px; color: ${MARCA.lienzo}; opacity: 0;">${params.preheader}${'&nbsp;&zwnj;'.repeat(60)}</div>`
      : '';

    return `<!DOCTYPE html>
<html lang="es" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="x-apple-disable-message-reformatting" />
  <meta name="color-scheme" content="light only" />
  <meta name="supported-color-schemes" content="light only" />
  <title>${params.titulo}</title>
  <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;700&display=swap" rel="stylesheet" />
  <style>
    body { margin: 0; padding: 0; width: 100% !important; -webkit-text-size-adjust: 100%; }
    a { color: ${MARCA.primario}; }
    @media (max-width: 620px) {
      .cx-tarjeta { border-radius: 0 !important; border-left: 0 !important; border-right: 0 !important; }
      .cx-pad { padding-left: 24px !important; padding-right: 24px !important; }
      .cx-titulo { font-size: 22px !important; }
    }
  </style>
</head>
<body style="margin: 0; padding: 0; background-color: ${MARCA.lienzo};">
  ${preheader}
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${MARCA.lienzo}" style="background-color: ${MARCA.lienzo};">
    <tr>
      <td align="center" style="padding: 32px 12px;">
        <table role="presentation" class="cx-tarjeta" width="600" cellpadding="0" cellspacing="0" border="0" style="width: 100%; max-width: 600px; background-color: ${MARCA.superficie}; border: 1px solid ${MARCA.borde}; border-radius: 16px; overflow: hidden;">
          <tr>
            <td height="6" bgcolor="${MARCA.primario}" style="height: 6px; line-height: 6px; font-size: 0; background-color: ${MARCA.primario}; background-image: linear-gradient(90deg, ${MARCA.degradeDesde}, ${MARCA.degradeHasta});">&nbsp;</td>
          </tr>
          <tr>
            <td class="cx-pad" style="padding: 28px 40px 8px;">
              <a href="${this.front}" target="_blank" style="text-decoration: none;">
                <img src="${this.assets}/images/email/logo-camionex.png" width="160" height="45" alt="CamioNex" style="display: block; width: 160px; height: auto; border: 0; outline: none; font-family: ${FUENTE}; font-size: 22px; font-weight: 700; color: ${MARCA.texto};" />
              </a>
            </td>
          </tr>
          <tr>
            <td class="cx-pad" style="padding: 24px 40px 8px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                ${etiqueta}
                <tr><td>
                  <h1 class="cx-titulo" style="margin: 0 0 20px; font-family: ${FUENTE}; font-size: 24px; line-height: 1.3; font-weight: 700; color: ${MARCA.texto};">${params.titulo}</h1>
                </td></tr>
              </table>
              ${params.cuerpo}
              ${boton}
              ${alternativo}
              ${params.despuesDelBoton ?? ''}
            </td>
          </tr>
          <tr>
            <td class="cx-pad" style="padding: 8px 40px 32px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr><td style="border-top: 1px solid ${MARCA.borde}; padding-top: 20px; font-family: ${FUENTE}; font-size: 14px; line-height: 1.5; color: ${MARCA.secundario};">
                  Saludos,<br /><strong style="color: ${MARCA.texto};">${params.firma ?? 'Equipo CamioNex'}</strong>
                </td></tr>
              </table>
            </td>
          </tr>
        </table>
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width: 100%; max-width: 600px;">
          <tr>
            <td class="cx-pad" align="center" style="padding: 20px 40px 0; font-family: ${FUENTE}; font-size: 12px; line-height: 1.6; color: ${MARCA.secundario};">
              <strong style="color: ${MARCA.cuerpo};">CamioNex</strong> · tecnología para flotas<br />
              <a href="${this.front}" style="color: ${MARCA.secundario};">camionex.com.ar</a>
              &nbsp;·&nbsp;
              <a href="${this.front}/seguridad" style="color: ${MARCA.secundario};">Seguridad</a>
              &nbsp;·&nbsp;
              <a href="${this.front}/politica-de-privacidad" style="color: ${MARCA.secundario};">Privacidad</a>
              <p style="margin: 12px 0 0; font-family: ${FUENTE}; font-size: 12px; line-height: 1.5; color: ${MARCA.secundario};">
                Recibís este correo por tu cuenta en CamioNex. Nunca te vamos a pedir tu contraseña por mail.
              </p>
              ${pie}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
  }

  /** Recuadro con pares rótulo / valor: montos, fechas, datos de un período. */
  private resumen(filas: [string, string][]): string {
    const tr = filas
      .map(
        ([rotulo, valor], i) => `<tr>
          <td style="padding: 12px 16px; ${i ? `border-top: 1px solid ${MARCA.borde};` : ''} font-family: ${FUENTE}; font-size: 14px; color: ${MARCA.secundario};">${rotulo}</td>
          <td align="right" style="padding: 12px 16px; ${i ? `border-top: 1px solid ${MARCA.borde};` : ''} font-family: ${FUENTE}; font-size: 15px; font-weight: 700; color: ${MARCA.texto};">${valor}</td>
        </tr>`,
      )
      .join('');
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin: 0 0 24px; background-color: ${MARCA.suave}; border: 1px solid ${MARCA.borde}; border-radius: 12px; border-collapse: separate;">${tr}</table>`;
  }

  /** Recuadro de aviso con borde de color a la izquierda. */
  private aviso(html: string, tono: TonoEmail): string {
    const t = TONOS[tono];
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin: 0 0 24px;">
      <tr><td style="padding: 14px 16px; background-color: ${t.fondo}; border-left: 4px solid ${t.color}; border-radius: 8px; font-family: ${FUENTE}; font-size: 14px; line-height: 1.55; color: ${MARCA.cuerpo};">${html}</td></tr>
    </table>`;
  }

  // ─────────────────────────── Alta de usuarios ─────────────────────────────

  async sendEmailUserCreated(email: string) {
    await this.despachar({
      to: email,
      subject: 'Tu cuenta en CamioNex fue creada',
      html: this.plantilla({
        etiqueta: 'Bienvenida',
        titulo: 'Te damos la bienvenida a CamioNex',
        preheader: 'Ya tenés tu cuenta para gestionar la flota.',
        cuerpo: `
          <p style="${P}">Se creó una cuenta para vos en CamioNex, el sistema de gestión de la flota de tu empresa.</p>
          <p style="${P2}">La contraseña te la pasa el administrador de tu empresa.</p>`,
        cta: { texto: 'Ingresar a CamioNex', url: `${this.front}/auth/login` },
      }),
    });
  }

  async sendQuoteEmail(
    email: string,
    data: {
      number: string;
      clientName: string;
      totalAmount: number;
      validUntil: string | null;
    },
  ) {
    const validez = data.validUntil
      ? new Date(data.validUntil).toLocaleDateString('es-AR')
      : 'No especificada';

    await this.despachar({
      to: email,
      subject: `Presupuesto ${data.number} - ${data.clientName}`,
      html: this.plantilla({
        etiqueta: 'Presupuesto',
        titulo: `Presupuesto ${escapeHtml(data.number)}`,
        preheader: `Total ${this.importe(data.totalAmount)}.`,
        cuerpo: `
          <p style="${P}">Hola <strong>${escapeHtml(data.clientName)}</strong>, te enviamos el presupuesto que pediste.</p>
          ${this.resumen([
            ['Número', escapeHtml(data.number)],
            ['Total', this.importe(data.totalAmount)],
            ['Validez', validez],
          ])}
          <p style="${P2}">Para aprobarlo o hacer consultas, respondé este correo.</p>`,
      }),
    });
  }

  // ─────────────────── Activación y re-enganche ───────────────────────────

  /**
   * Emails de activación y re-enganche (`EngagementService`). Mismo maquetado
   * que el resto, firmados por una persona y con el link de baja al pie.
   *
   * Las respuestas van a `EMAIL_REPLY_TO`: cada uno de estos emails cierra con
   * "respondé este mail", así que tienen que llegar a una casilla que alguien
   * lea. El encabezado `List-Unsubscribe` es la baja en un clic que ofrecen
   * Gmail y Outlook (RFC 8058); sin él, quien no quiere recibirlos marca spam.
   */
  async sendEngagementEmail(datos: {
    to: string;
    subject: string;
    titulo: string;
    parrafos: string[];
    cta: { texto: string; url: string };
    nota?: string;
    cierre: string;
    firma: string;
    bajaUrl?: string | null;
    bajaUnClicUrl?: string | null;
  }) {
    const cuerpo = datos.parrafos.map((p) => `<p style="${P}">${p}</p>`).join('');
    // La nota aclara el botón ("el enlace vence en 24 horas"): va debajo.
    const nota = datos.nota
      ? `<p style="${P2} margin-top: -12px;">${datos.nota}</p>`
      : '';

    await this.despachar({
      to: datos.to,
      replyTo: process.env.EMAIL_REPLY_TO || undefined,
      subject: datos.subject,
      headers: datos.bajaUnClicUrl
        ? {
            'List-Unsubscribe': `<${datos.bajaUnClicUrl}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          }
        : undefined,
      html: this.plantilla({
        titulo: datos.titulo,
        cuerpo,
        cta: datos.cta,
        // El cierre va después del botón: es lo último que se lee antes de la firma.
        despuesDelBoton: `${nota}<p style="${P2}">${datos.cierre}</p>`,
        firma: datos.firma,
        pie: datos.bajaUrl
          ? `¿No querés recibir más estos emails? <a href="${datos.bajaUrl}" style="color: ${MARCA.secundario};">Darme de baja</a>.`
          : undefined,
      }),
    });
  }

  // ───────────────────────── Cobranza (fase 9) ─────────────────────────────

  /** `$ 283.800,00`. Mismo formato que ve el cliente en la aplicación. */
  private importe(valor: number): string {
    return new Intl.NumberFormat('es-AR', {
      style: 'currency',
      currency: 'ARS',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(Number(valor) || 0);
  }

  private fecha(valor: Date | string): string {
    return new Date(valor).toLocaleDateString('es-AR');
  }

  private get linkDePago(): string {
    return `${this.front}/estado-plan`;
  }

  /** Se emitió el período del mes. */
  async sendPeriodoEmitido(
    to: string,
    datos: {
      periodStart: Date;
      periodEnd: Date;
      amount: number;
      expiration: Date;
    },
  ) {
    await this.despachar({
      to,
      subject: `Tu factura de CamioNex — ${this.fecha(datos.periodStart)}`,
      html: this.plantilla({
        etiqueta: 'Facturación',
        titulo: 'Se emitió tu período mensual',
        preheader: `${this.importe(datos.amount)}, vence el ${this.fecha(datos.expiration)}.`,
        cuerpo: `
          ${this.resumen([
            ['Período', `${this.fecha(datos.periodStart)} al ${this.fecha(datos.periodEnd)}`],
            ['Importe', this.importe(datos.amount)],
            ['Vencimiento', this.fecha(datos.expiration)],
          ])}
          <p style="${P2}">Podés ver el detalle de lo facturado y pagarlo desde tu panel.</p>`,
        cta: { texto: 'Ver y pagar', url: this.linkDePago },
      }),
    });
  }

  /** Faltan pocos días para el vencimiento y sigue impago. */
  async sendVencimientoProximo(
    to: string,
    datos: { amount: number; expiration: Date; dias: number },
  ) {
    await this.despachar({
      to,
      subject: `Tu factura de CamioNex vence en ${datos.dias} día${datos.dias === 1 ? '' : 's'}`,
      html: this.plantilla({
        tono: 'alerta',
        etiqueta: 'Facturación',
        titulo: 'Tenés un pago por vencer',
        preheader: `Queda pendiente ${this.importe(datos.amount)}.`,
        cuerpo: `
          ${this.resumen([
            ['Pendiente', this.importe(datos.amount)],
            ['Vencimiento', this.fecha(datos.expiration)],
          ])}
          <p style="${P2}">Si ya lo pagaste, ignorá este correo: la acreditación puede demorar unas horas.</p>`,
        cta: { texto: 'Pagar ahora', url: this.linkDePago },
      }),
    });
  }

  /** Se acreditó un pago. */
  async sendPagoRecibido(
    to: string,
    datos: { amount: number; periodStart: Date },
  ) {
    await this.despachar({
      to,
      subject: 'Recibimos tu pago | CamioNex',
      html: this.plantilla({
        tono: 'exito',
        etiqueta: 'Pago acreditado',
        titulo: '¡Gracias! Recibimos tu pago',
        preheader: 'Tu cuenta queda al día.',
        cuerpo: `
          ${this.resumen([
            ['Importe', this.importe(datos.amount)],
            ['Período', `desde el ${this.fecha(datos.periodStart)}`],
          ])}
          <p style="${P}">Tu cuenta queda al día.</p>`,
        cta: { texto: 'Ver mi plan', url: this.linkDePago },
      }),
    });
  }

  /** Venció sin pago: la cuenta pasa a mora, todavía sin bloqueo. */
  async sendCuentaEnMora(
    to: string,
    datos: { amount: number; diasDeGracia: number; bloqueaEl: Date },
  ) {
    await this.despachar({
      to,
      subject: 'Tenés un pago vencido | CamioNex',
      html: this.plantilla({
        tono: 'alerta',
        etiqueta: 'Pago vencido',
        titulo: 'Tu cuenta quedó con un pago vencido',
        preheader: `Seguís usando CamioNex normalmente hasta el ${this.fecha(datos.bloqueaEl)}.`,
        cuerpo: `
          ${this.resumen([
            ['Pendiente', this.importe(datos.amount)],
            ['Pasa a solo lectura', this.fecha(datos.bloqueaEl)],
          ])}
          <p style="${P}">Podés seguir usando CamioNex con normalidad durante <strong>${datos.diasDeGracia} días</strong>.</p>
          ${this.aviso(
            `Si no llegamos a registrar el pago antes del <strong>${this.fecha(datos.bloqueaEl)}</strong>, la cuenta pasa a solo lectura: vas a poder consultar toda tu información, pero no cargar novedades. <strong>Tus datos no se borran.</strong>`,
            'alerta',
          )}`,
        cta: { texto: 'Regularizar', url: this.linkDePago },
      }),
    });
  }

  /** Se agotó la gracia: la cuenta pasa a solo lectura. */
  async sendCuentaBloqueada(to: string, datos: { amount: number }) {
    await this.despachar({
      to,
      subject: 'Tu cuenta de CamioNex pasó a solo lectura',
      html: this.plantilla({
        tono: 'peligro',
        etiqueta: 'Cuenta en solo lectura',
        titulo: 'Tu cuenta pasó a solo lectura',
        preheader: 'No se borró nada. Se reactiva sola apenas se acredite el pago.',
        cuerpo: `
          <p style="${P}">Quedaron <strong>${this.importe(datos.amount)}</strong> sin pagar después del período de gracia, así que la cuenta pasó a <strong>solo lectura</strong>.</p>
          ${this.aviso(
            'Seguís viendo toda tu información y podés seguir descargando lo que necesites. <strong>No se borró nada.</strong> Apenas se acredite el pago, la cuenta se reactiva sola.',
            'info',
          )}`,
        cta: { texto: 'Pagar y reactivar', url: this.linkDePago },
      }),
    });
  }

  /** Faltan 7, 3 o 1 días para que termine la prueba gratuita. */
  async sendTrialPorVencer(
    to: string,
    datos: { dias: number; terminaEl: Date },
  ) {
    const dias = `${datos.dias} día${datos.dias === 1 ? '' : 's'}`;
    await this.despachar({
      to,
      subject: `Te quedan ${dias} de prueba en CamioNex`,
      html: this.plantilla({
        tono: datos.dias <= 1 ? 'alerta' : 'info',
        etiqueta: 'Prueba gratuita',
        titulo: `Te quedan ${dias} de prueba`,
        preheader: `Tu prueba termina el ${this.fecha(datos.terminaEl)}.`,
        cuerpo: `
          <p style="${P}">Tu prueba gratuita de CamioNex termina el <strong>${this.fecha(datos.terminaEl)}</strong>.</p>
          <p style="${P2}">Cuando termine, la cuenta pasa a solo lectura hasta que actives un plan. <strong>Tus datos no se borran</strong> y todo vuelve a funcionar apenas contrates.</p>`,
        cta: { texto: 'Ver planes', url: this.linkDePago },
      }),
    });
  }

  /**
   * Aviso interno: hay cuentas a un día del bloqueo.
   *
   * Es la mitigación de R9.3. Un bloqueo automático sobre un cliente que sí
   * pagó —una transferencia sin conciliar, un webhook que no llegó— se arregla
   * en un minuto si alguien lo ve venir, y cuesta un cliente si se entera el
   * cliente primero.
   */
  async sendAvisoBloqueoInminente(
    to: string,
    empresas: { name: string; amount: number; bloqueaEl: Date }[],
  ) {
    const celda = `padding: 10px 12px; border-top: 1px solid ${MARCA.borde}; font-family: ${FUENTE}; font-size: 14px; color: ${MARCA.cuerpo};`;
    const filas = empresas
      .map(
        (e) => `<tr>
            <td style="${celda}">${escapeHtml(e.name)}</td>
            <td align="right" style="${celda} font-weight: 700;">${this.importe(e.amount)}</td>
            <td style="${celda}">${this.fecha(e.bloqueaEl)}</td>
          </tr>`,
      )
      .join('');
    const th = `padding: 10px 12px; font-family: ${FUENTE}; font-size: 12px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: ${MARCA.secundario};`;

    await this.despachar({
      to,
      subject: `[CamioNex] ${empresas.length} cuenta(s) por bloquearse mañana`,
      html: this.plantilla({
        tono: 'peligro',
        etiqueta: 'Aviso interno',
        titulo: 'Cuentas a un día del bloqueo',
        preheader: `${empresas.length} cuenta(s) se bloquean mañana si no se registra el pago.`,
        cuerpo: `
          <p style="${P2}">Se bloquean mañana si no se registra el pago. Revisá si alguna pagó por fuera de Mercado Pago antes de que el cron las suspenda.</p>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin: 0 0 24px; border: 1px solid ${MARCA.borde}; border-radius: 12px; border-collapse: separate;">
            <tr style="background-color: ${MARCA.suave};">
              <th align="left" style="${th}">Empresa</th>
              <th align="right" style="${th}">Deuda</th>
              <th align="left" style="${th}">Bloqueo</th>
            </tr>
            ${filas}
          </table>`,
        cta: { texto: 'Abrir cobranzas', url: `${this.front}/superadmin/cobranzas` },
      }),
    });
  }

  // ───────────────────────── Acceso a la cuenta ─────────────────────────────

  async sendEmailResetPassword(email: string, token: string) {
    await this.despachar({
      to: email,
      subject: 'Restablecé tu contraseña | CamioNex',
      html: this.plantilla({
        etiqueta: 'Seguridad',
        titulo: 'Restablecé tu contraseña',
        preheader: 'Pediste cambiar la contraseña de tu cuenta.',
        cuerpo: `
          <p style="${P}">Recibimos un pedido para restablecer la contraseña de tu cuenta en CamioNex.</p>`,
        cta: {
          texto: 'Elegir una contraseña nueva',
          url: `${this.front}/auth/reset-password?token=${token}`,
        },
        enlaceAlternativo: true,
        despuesDelBoton: `<p style="${P2}">Si no lo pediste vos, ignorá este correo: tu contraseña no cambia.</p>`,
      }),
    });
  }

  /**
   * Confirmación de la casilla en el alta pública.
   *
   * Es el único mail cuyo botón **desbloquea el acceso**: hasta que se toca, la
   * cuenta existe pero no puede entrar. Por eso dice qué pasa si no se hace
   * nada, en vez de dejar a alguien esperando frente a un login que lo rechaza
   * sin explicar por qué.
   */
  async sendVerificacionEmail(
    to: string,
    datos: { token: string; nombre?: string; horas: number },
  ) {
    const link = `${this.front}/auth/verify-email?token=${datos.token}`;

    await this.despachar({
      to,
      subject: 'Confirmá tu correo | CamioNex',
      html: this.plantilla({
        etiqueta: 'Bienvenida',
        titulo: datos.nombre
          ? `${escapeHtml(datos.nombre)}, confirmá tu correo para empezar`
          : 'Confirmá tu correo para empezar',
        preheader: 'Falta un solo paso para entrar a tu prueba gratuita.',
        cuerpo: `
          <p style="${P}">Tu cuenta de CamioNex ya está creada. Falta un solo paso: confirmá que esta casilla es tuya y entrás directo a tu prueba gratuita.</p>
          ${this.aviso('<strong>Hasta que lo confirmes no vas a poder iniciar sesión.</strong>', 'info')}`,
        cta: { texto: 'Confirmar mi correo', url: link },
        enlaceAlternativo: true,
        despuesDelBoton: `<p style="${P2}">El enlace vence en ${datos.horas} horas. Si no creaste una cuenta en CamioNex, ignorá este correo.</p>`,
      }),
    });
  }

  /**
   * Invitación a sumarse a una empresa ya existente.
   *
   * El asunto nombra a la empresa y no a CamioNex: quien lo recibe conoce a su
   * empleador, no necesariamente al proveedor de software, y un asunto que sólo
   * dice "CamioNex" se lee como publicidad y se borra.
   */
  async sendInvitacion(
    to: string,
    datos: {
      token: string;
      empresa: string;
      rol: string;
      invitadoPor?: string;
      expiresAt: Date;
    },
  ) {
    const link = `${this.front}/invite/${datos.token}`;
    const empresa = escapeHtml(datos.empresa);

    await this.despachar({
      to,
      subject: `${datos.empresa} te invitó a CamioNex`,
      html: this.plantilla({
        etiqueta: 'Invitación',
        titulo: `Te sumaron a ${empresa}`,
        preheader: `${datos.invitadoPor ? `${escapeHtml(datos.invitadoPor)} te invitó` : 'Te invitaron'} a usar CamioNex.`,
        cuerpo: `
          <p style="${P}">${datos.invitadoPor ? `${escapeHtml(datos.invitadoPor)} te invitó` : 'Te invitaron'} a sumarte a <strong>${empresa}</strong> en CamioNex, el sistema con el que la empresa gestiona su flota.</p>
          ${this.resumen([
            ['Perfil', escapeHtml(datos.rol)],
            ['El enlace vence', this.fecha(datos.expiresAt)],
          ])}
          <p style="${P2}">Al aceptar elegís tu contraseña y entrás.</p>`,
        cta: { texto: 'Aceptar la invitación', url: link },
        enlaceAlternativo: true,
      }),
    });
  }

  // ─────────────────── Avisos de seguridad (auditoría 3.8) ─────────────────

  private get linkRecuperar(): string {
    return `${this.front}/auth/forgot-password`;
  }

  private avisoSiNoFuisteVos(): string {
    return this.aviso(
      '<strong>¿No fuiste vos?</strong> Restablecé la contraseña ahora y avisale al administrador de tu empresa.',
      'alerta',
    );
  }

  async sendPasswordChanged(to: string) {
    await this.despachar({
      to,
      subject: 'Cambiaste tu contraseña de CamioNex',
      html: this.plantilla({
        etiqueta: 'Seguridad',
        titulo: 'Tu contraseña cambió',
        preheader: 'Se cerraron las sesiones abiertas en otros dispositivos.',
        cuerpo: `
          <p style="${P}">La contraseña de tu cuenta se cambió el ${fechaHora(new Date())} (hora de Argentina). Se cerraron las sesiones abiertas en otros dispositivos.</p>
          ${this.avisoSiNoFuisteVos()}`,
        cta: { texto: 'Restablecer la contraseña', url: this.linkRecuperar },
      }),
    });
  }

  async sendTwoFactorChanged(to: string, activada: boolean) {
    const cuando = `El ${fechaHora(new Date())} (hora de Argentina)`;
    await this.despachar({
      to,
      subject: activada
        ? 'Activaste la verificación en dos pasos de CamioNex'
        : 'Desactivaste la verificación en dos pasos de CamioNex',
      html: this.plantilla({
        tono: activada ? 'exito' : 'alerta',
        etiqueta: 'Seguridad',
        titulo: activada
          ? 'Verificación en dos pasos activada'
          : 'Verificación en dos pasos desactivada',
        preheader: activada
          ? 'Tu cuenta ahora pide un código además de la contraseña.'
          : 'Tu cuenta ahora sólo pide la contraseña.',
        cuerpo: `
          <p style="${P}">${
            activada
              ? `${cuando} activaste la verificación en dos pasos. Desde ahora, para entrar te vamos a pedir también el código de tu app de autenticación.`
              : `${cuando} se desactivó la verificación en dos pasos. Desde ahora sólo se pide la contraseña para entrar.`
          }</p>
          ${activada ? `<p style="${P2}">Guardá los códigos de recuperación en un lugar seguro: son la forma de entrar si perdés el teléfono.</p>` : ''}
          ${this.avisoSiNoFuisteVos()}`,
        cta: { texto: 'Restablecer la contraseña', url: this.linkRecuperar },
      }),
    });
  }

  async sendLoginLocked(to: string, datos: { hasta: Date; intentos: number }) {
    await this.despachar({
      to,
      subject: 'Frenamos varios intentos de ingresar a tu cuenta',
      html: this.plantilla({
        tono: 'peligro',
        etiqueta: 'Seguridad',
        titulo: 'Trabamos el ingreso a tu cuenta por un rato',
        preheader: `Hubo ${datos.intentos} intentos con una contraseña incorrecta.`,
        cuerpo: `
          <p style="${P}">Hubo ${datos.intentos} intentos seguidos de ingresar a tu cuenta con una contraseña incorrecta. Para protegerla, el ingreso queda trabado hasta el ${fechaHora(datos.hasta)} (hora de Argentina).</p>
          <p style="${P2}">Si fuiste vos y no recordás la contraseña, restablecela: eso destraba el ingreso en el momento. Si no fuiste vos, nadie entró; igual conviene elegir una contraseña larga que no uses en otros sitios.</p>`,
        cta: { texto: 'Restablecer la contraseña', url: this.linkRecuperar },
      }),
    });
  }

  async sendAdminGranted(
    to: string,
    datos: { empresa: string; nombre: string; email: string; porQuien?: string | null },
  ) {
    const quien = `${escapeHtml(datos.nombre)} (${escapeHtml(datos.email)})`;
    const por = datos.porQuien ? ` Lo hizo ${escapeHtml(datos.porQuien)}.` : '';
    await this.despachar({
      to,
      subject: `Hay un administrador nuevo en ${datos.empresa}`,
      html: this.plantilla({
        tono: 'alerta',
        etiqueta: 'Seguridad',
        titulo: 'Hay un administrador nuevo',
        preheader: `${escapeHtml(datos.nombre)} ahora puede ver y cambiar todo.`,
        cuerpo: `
          <p style="${P}">${quien} ahora es administrador de <strong>${escapeHtml(datos.empresa)}</strong> en CamioNex: puede ver y cambiar todo, también los usuarios.${por}</p>
          <p style="${P2}">Si no lo esperabas, revisá el equipo de la empresa.</p>`,
        cta: { texto: 'Ver el equipo', url: `${this.front}/admin/equipo` },
      }),
    });
  }

  async sendDataExportDone(
    to: string,
    datos: { empresa: string; porQuien: string; fecha: Date },
  ) {
    await this.despachar({
      to,
      subject: `Se descargaron todos los datos de ${datos.empresa}`,
      html: this.plantilla({
        etiqueta: 'Seguridad',
        titulo: 'Se descargaron todos los datos de la empresa',
        preheader: `${escapeHtml(datos.porQuien)} descargó la exportación completa.`,
        cuerpo: `
          <p style="${P}">${escapeHtml(datos.porQuien)} descargó la exportación completa de los datos de <strong>${escapeHtml(datos.empresa)}</strong> el ${fechaHora(datos.fecha)} (hora de Argentina).</p>
          <p style="${P2}">Te avisamos cada vez que pasa. Si no lo esperabas, revisá quién tiene el rol de administrador.</p>`,
      }),
    });
  }
}
