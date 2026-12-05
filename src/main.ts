import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { NestExpressApplication } from '@nestjs/platform-express';
import { json, urlencoded } from 'express';
import { securityHeaders } from './common/security-headers';
import { origenPermitido } from './common/utils/origenes-permitidos';

/**
 * Variables sin las cuales la app arranca igual y falla después, en silencio.
 *
 * No están acá las de base de datos ni las de S3 a propósito: ésas ya explotan
 * solas y con un mensaje claro —TypeORM al conectar y `StorageService` en su
 * constructor—, así que repetirlas sería ruido. Las de esta lista son las
 * traicioneras: el proceso levanta, el log dice "corriendo en 127.0.0.1:5006",
 * y el fallo recién aparece cuando un usuario intenta algo.
 *
 * - `JWT_SECRET`: sin ella todo intento de login devuelve 500.
 * - `FRONT_URL` (sólo en producción): sin ella la lista de orígenes de CORS
 *   queda vacía y **toda escritura desde el navegador devuelve 500**; además
 *   los mails de invitación, verificación y reset de contraseña salen con
 *   links sin host. Este error ya se produjo dos veces por escribir mal el
 *   nombre de la variable (`FRONTEND_URL`, `FRONT`) y las dos veces se
 *   descubrió en producción: de ahí que valga la pena chequearlo al arrancar.
 * - `BACK_URL`: sólo exigible si Mercado Pago está configurado. Es la URL a la
 *   que MP manda los avisos de pago; si queda relativa, MP postea al vacío y
 *   los pagos no se acreditan sin ningún error visible.
 */
function verificarEntorno(): void {
  const faltantes: string[] = [];

  if (!process.env.JWT_SECRET) faltantes.push('JWT_SECRET');

  if (process.env.NODE_ENV === 'production' && !process.env.FRONT_URL) {
    faltantes.push('FRONT_URL');
  }

  if (process.env.MP_ACCESS_TOKEN && !process.env.BACK_URL) {
    faltantes.push('BACK_URL (obligatoria si está definida MP_ACCESS_TOKEN)');
  }

  // Sin el secreto se rechazan todos los avisos de MP y los pagos no se
  // acreditan. En desarrollo se tolera para poder arrancar antes de tenerlo.
  if (
    process.env.NODE_ENV === 'production' &&
    process.env.MP_ACCESS_TOKEN &&
    !process.env.MP_WEBHOOK_SECRET
  ) {
    faltantes.push(
      'MP_WEBHOOK_SECRET (obligatoria si está definida MP_ACCESS_TOKEN)',
    );
  }

  if (faltantes.length > 0) {
    throw new Error(
      `Faltan variables de entorno obligatorias: ${faltantes.join(', ')}. ` +
        `Revisá el archivo .env.${process.env.NODE_ENV || 'development'}.`,
    );
  }
}

async function bootstrap() {
  const isProd = process.env.NODE_ENV === 'production';
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    // En producción sólo errores y advertencias (auditoría 2.4): el resto es
    // ruido y, tarde o temprano, un log con datos que no tenían que quedar.
    logger: isProd ? ['error', 'warn'] : undefined,
    // El tamaño del cuerpo se fija abajo, explícito.
    bodyParser: false,
  });

  // Después de crear la app y no antes: las variables de los archivos `.env.*`
  // las carga `ConfigModule` durante la inicialización del módulo, así que
  // hasta esta línea `process.env` todavía no las tiene.
  verificarEntorno();

  app.setGlobalPrefix('api/v1');

  // No anunciar que la API corre sobre Express.
  app.disable('x-powered-by');

  // HSTS, nosniff, sin iframes, Referrer-Policy y CSP cerrada (ver
  // security-headers). La API nunca sirve páginas.
  app.use(securityHeaders(isProd));

  // Límite de cuerpo explícito (auditoría 2.4). Los archivos van por multipart,
  // con su propio tope; las firmas también se suben como archivo. Las
  // planillas (checklists, OEA) y la sincronización de la bitácora del chofer
  // mandan muchos renglones juntos: ésas tienen más margen.
  const RUTAS_GRANDES = /^\/api\/v1\/(checklists|checklist-templates|oea|trip-log)/;
  const jsonChico = json({ limit: '50kb' });
  const jsonGrande = json({ limit: '1mb' });
  app.use((req, res, next) =>
    (RUTAS_GRANDES.test(req.originalUrl ?? req.url) ? jsonGrande : jsonChico)(req, res, next),
  );
  app.use(urlencoded({ extended: true, limit: '50kb' }));

  // Cuántos proxies hay delante de la aplicación.
  //
  // Importa desde que el rate limit está activo: en producción la app escucha en
  // texto plano y es nginx quien termina TLS, así que sin esto `req.ip` es
  // siempre la IP del proxy y **todo el tráfico anónimo comparte un solo
  // contador**. El límite del login son 20 intentos cada 10 minutos: sumados
  // entre todos los clientes, se agota en minutos y deja a todo el mundo afuera.
  //
  // El default en producción es 1 (nginx en la misma máquina). Si mañana se
  // suma un balanceador o un CDN, hay que subirlo a 2: contar de menos hace que
  // se lea la IP del salto equivocado.
  //
  // El riesgo del otro lado es conocido y menor: confiar en `X-Forwarded-For`
  // permite que alguien falsee su IP y se saltee su propio límite. Es preferible
  // a bloquear a los usuarios legítimos, que es lo que pasa si se cuenta de
  // menos.
  const saltosDeProxy = Number(
    process.env.TRUST_PROXY ?? (process.env.NODE_ENV === 'production' ? 1 : 0),
  );
  if (saltosDeProxy > 0) {
    app.set('trust proxy', saltosDeProxy);
  }

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: false,
      transform: true,
    }),
  );

  app.enableCors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);

      if (origenPermitido(origin)) return callback(null, true);

      return callback(new Error('Not allowed by CORS'));
    },
    credentials: true,
    // Nombre de las descargas (Excel, Mis datos): sin esto el navegador no lo deja leer.
    exposedHeaders: ['Content-Disposition'],
  });

  if (process.env.NODE_ENV !== 'production') {
    const config = new DocumentBuilder()
      .setTitle('CamioNex')
      .setDescription('API de gestión de flotas de camiones.')
      .setVersion('1.0')
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('swagger', app, document);
  }

  const port = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

  // En producción escucha sólo en loopback: nginx corre en la misma máquina y
  // es el único que necesita llegar. Con `0.0.0.0` el puerto queda publicado en
  // todas las interfaces y lo único que lo tapa es el security group —un
  // candado que administra otra gente y que en un EC2 compartido con otros
  // sistemas ya está abierto para otras cosas—.
  //
  // En desarrollo sigue en `0.0.0.0`, que es lo que permite probar desde el
  // celular. `HOST` lo fuerza si algún día esto corre en un contenedor, donde
  // atarse a loopback dejaría al proceso incomunicado.
  const host =
    process.env.HOST ??
    (process.env.NODE_ENV === 'production' ? '127.0.0.1' : '0.0.0.0');

  await app.listen(port, host);
  console.log(
    `✅ CamioNex API corriendo en ${host}:${port} - Modo ${process.env.NODE_ENV}`,
  );
}

bootstrap();
