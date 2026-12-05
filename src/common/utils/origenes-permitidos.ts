/**
 * Orígenes que el navegador puede declarar en producción. Los usan la API
 * (CORS en main.ts) y los WebSockets (gateways): la misma lista en los dos.
 *
 * Se derivan de `FRONT_URL` en vez de listarse a mano: así el dominio se cambia
 * en un solo lugar. Se aceptan **siempre las dos** formas, con `www` y sin
 * `www`, porque cuál llega depende de por dónde entró el usuario y de si el
 * redirect del proxy corre antes o después de la petición. Aceptar una sola
 * deja media puerta cerrada, y el síntoma —un 500 en las escrituras, sólo para
 * algunos usuarios— es de los más difíciles de asociar a CORS.
 *
 * `CORS_EXTRA_ORIGINS` (lista separada por comas, opcional) queda para los
 * orígenes que no se derivan del dominio: la app empaquetada con Capacitor se
 * presenta como `capacitor://localhost`, que no se parece en nada a FRONT_URL.
 */
export function origenesPermitidos(): string[] {
  const base = (process.env.FRONT_URL ?? '').trim().replace(/\/+$/, '');
  const origenes: string[] = [];

  if (base) {
    origenes.push(base);
    origenes.push(
      base.includes('://www.')
        ? base.replace('://www.', '://')
        : base.replace('://', '://www.'),
    );
  }

  for (const extra of (process.env.CORS_EXTRA_ORIGINS ?? '').split(',')) {
    const limpio = extra.trim().replace(/\/+$/, '');
    if (limpio) origenes.push(limpio);
  }

  return origenes;
}

/**
 * En desarrollo se acepta localhost y cualquier IP de LAN privada, así se
 * puede probar desde el celular u otra PC con `nuxt dev --host`.
 * (10.0.2.2 = host de la máquina desde el emulador de Android.)
 */
const LAN_ORIGIN =
  /^https?:\/\/(localhost|127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(:\d+)?$/;

let cache: string[] | null = null;

/** Si un origen declarado por el navegador puede llamar a la API o a los sockets. */
export function origenPermitido(origin: string): boolean {
  if (process.env.NODE_ENV !== 'production') return LAN_ORIGIN.test(origin);
  // Se calcula una sola vez: la lista no cambia en caliente.
  cache ??= origenesPermitidos();
  return cache.includes(origin);
}
