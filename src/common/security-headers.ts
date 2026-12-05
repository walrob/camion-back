import helmet from 'helmet';

/**
 * Headers de seguridad de la API (helmet).
 *
 * La API sólo responde JSON, archivos y alguna redirección: nunca una página.
 * Por eso la CSP cierra todo y nadie la puede meter en un iframe. Fuera de
 * producción no va la CSP, que rompería la página de Swagger.
 *
 * El front y la API comparten sitio (www.camionex.com.ar y /api/v1; en
 * desarrollo, puertos distintos de localhost, que también es el mismo sitio):
 * Cross-Origin-Resource-Policy `same-site` deja que el front muestre lo que
 * sirve la API y que ningún otro sitio lo embeba.
 */
export function securityHeaders(isProd: boolean) {
  return helmet({
    contentSecurityPolicy: isProd
      ? {
          useDefaults: false,
          directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
        }
      : false,
    crossOriginResourcePolicy: { policy: 'same-site' },
    strictTransportSecurity: { maxAge: 31536000, includeSubDomains: true },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  });
}
