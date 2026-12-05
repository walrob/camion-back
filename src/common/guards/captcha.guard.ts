import {
  applyDecorators,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

const CAPTCHA_ACTION = 'captchaAction';
const VERIFY_URL = 'https://www.google.com/recaptcha/api/siteverify';
const TIMEOUT_MS = 4000;
export const CAPTCHA_FAILED = 'CAPTCHA_FAILED';

/**
 * reCAPTCHA v3 en los formularios públicos que se pueden automatizar (login,
 * registro, recuperar contraseña, código del portal). El front manda el token
 * en el header `x-captcha-token`; la acción tiene que coincidir con la de la
 * ruta, así un token del registro no sirve para el login.
 *
 * Se activa con RECAPTCHA_SECRET_KEY (y la clave del sitio en el front): sin
 * ella no se valida nada, que es lo que pasa en desarrollo y en los tests. Si
 * Google no responde se deja pasar: el rate limit y el bloqueo por cuenta
 * siguen protegiendo, y el login no depende de un servicio externo.
 */
export function Captcha(action: string) {
  return applyDecorators(SetMetadata(CAPTCHA_ACTION, action), UseGuards(CaptchaGuard));
}

interface SiteVerifyResponse {
  success: boolean;
  score?: number;
  action?: string;
  'error-codes'?: string[];
}

@Injectable()
export class CaptchaGuard implements CanActivate {
  private readonly logger = new Logger(CaptchaGuard.name);

  constructor(private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const secret = process.env.RECAPTCHA_SECRET_KEY?.trim();
    if (!secret) return true;

    const action = this.reflector.get<string>(CAPTCHA_ACTION, context.getHandler());
    const request = context
      .switchToHttp()
      .getRequest<{ headers: Record<string, string | undefined>; ip?: string }>();
    const token = request.headers['x-captcha-token'];
    const failed = new ForbiddenException({
      message: 'No pudimos verificar que seas una persona. Recargá la página y probá de nuevo.',
      code: CAPTCHA_FAILED,
    });
    if (!token) throw failed;

    let result: SiteVerifyResponse;
    try {
      const res = await fetch(VERIFY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          secret,
          response: token,
          ...(request.ip && { remoteip: request.ip }),
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      result = (await res.json()) as SiteVerifyResponse;
    } catch (error) {
      this.logger.warn(`reCAPTCHA no respondió; se deja pasar (${action}): ${String(error)}`);
      return true;
    }

    const minScore = Number(process.env.RECAPTCHA_MIN_SCORE ?? 0.5);
    if (!result.success || result.action !== action || (result.score ?? 0) < minScore) {
      this.logger.warn(
        `reCAPTCHA rechazado en ${action}: success=${result.success} action=${result.action} score=${result.score} ${result['error-codes']?.join(',') ?? ''}`,
      );
      throw failed;
    }
    return true;
  }
}
