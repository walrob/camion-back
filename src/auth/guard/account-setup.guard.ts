import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

/** El front lo usa para llevar a la pantalla de cambiar la contraseña. */
export const PASSWORD_CHANGE_REQUIRED = 'PASSWORD_CHANGE_REQUIRED';
/** El front lo usa para abrir la configuración de la verificación en dos pasos. */
export const MFA_SETUP_REQUIRED = 'MFA_SETUP_REQUIRED';

const SETUP_ALLOWED = 'accountSetupAllowed';

/**
 * Marca las rutas que se pueden usar con la cuenta a medio configurar: la
 * sesión, el perfil, cambiar la contraseña y la verificación en dos pasos.
 */
export const SetupAllowed = () => SetMetadata(SETUP_ALLOWED, true);

/**
 * Corta todo lo demás mientras la cuenta tenga algo pendiente:
 *
 * - Contraseña temporal puesta por un administrador (`mustChangePassword`):
 *   quien la conoce —el administrador— no puede usar la cuenta del empleado.
 * - Superadmin sin verificación en dos pasos: ve todas las empresas.
 *
 * Bloquea también las lecturas. Corre después de AuthGuard.
 */
@Injectable()
export class AccountSetupGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const allowed = this.reflector.getAllAndOverride<boolean>(SETUP_ALLOWED, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (allowed) return true;

    const { user } = context
      .switchToHttp()
      .getRequest<{ user?: { mustChangePassword?: boolean; mfaSetupRequired?: boolean } }>();

    if (user?.mustChangePassword) {
      throw new ForbiddenException({
        message: 'Cambiá la contraseña temporal para seguir usando tu cuenta.',
        error: PASSWORD_CHANGE_REQUIRED,
      });
    }
    if (user?.mfaSetupRequired) {
      throw new ForbiddenException({
        message: 'Configurá la verificación en dos pasos para seguir usando tu cuenta.',
        error: MFA_SETUP_REQUIRED,
      });
    }
    return true;
  }
}
