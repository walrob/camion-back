import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Request } from 'express';
import { DataSource } from 'typeorm';
import {
  calcularCorteRetencion,
  setRetentionCutoff,
  setSystemContext,
  setTenantContext,
} from 'src/common/tenant/tenant-context';
import { PlanContextService } from 'src/plans/plan-context.service';
import { Role } from 'src/common/enums/role.enum';
import { loadSessionState, mfaSetupRequired, SessionState } from '../session-state';

/** El token es de antes de un cambio de contraseña, bloqueo o baja: hay que volver a entrar. */
export const SESSION_REVOKED = 'SESSION_REVOKED';

/** Payload del token de sesión. `tv` = versión de sesiones del usuario. */
export interface SessionTokenPayload {
  id: string;
  companyId?: string | null;
  role?: Role;
  status?: string;
  tv?: number;
}

/**
 * Verifica un token de sesión y lo contrasta con la base. Lo usan el guard de
 * HTTP y el de los WebSockets.
 *
 * Rechaza los tokens que no son de sesión aunque estén bien firmados: los de
 * confirmación de email y de restablecer la contraseña llevan `proposito` y
 * `sub` (no `id`), y el del segundo paso del login lleva `mfa`. Rechaza también
 * los de la vieja impersonación (`impersonating`), que ya no existe.
 */
export async function verifySessionToken(
  jwtService: JwtService,
  dataSource: DataSource,
  token: string,
): Promise<{ payload: SessionTokenPayload; state: SessionState }> {
  let payload: SessionTokenPayload & {
    proposito?: string;
    mfa?: boolean;
    impersonating?: boolean;
  };
  try {
    payload = await jwtService.verifyAsync(token);
  } catch {
    throw new UnauthorizedException();
  }
  if (
    !payload ||
    typeof payload.id !== 'string' ||
    payload.proposito ||
    payload.mfa ||
    payload.impersonating
  ) {
    throw new UnauthorizedException();
  }

  const state = await loadSessionState(dataSource, payload.id);
  if (!state) throw new UnauthorizedException();
  if ((payload.tv ?? 0) !== state.tokenVersion) {
    throw new UnauthorizedException({
      message: 'La sesión se cerró. Ingresá de nuevo.',
      error: SESSION_REVOKED,
    });
  }
  if (state.blocked) throw new UnauthorizedException('Usuario bloqueado.');

  return { payload, state };
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly planContext: PlanContextService,
    private readonly dataSource: DataSource,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const token = this.extractTokenFromHeader(request);

    if (!token) {
      throw new UnauthorizedException();
    }

    const { payload, state } = await verifySessionToken(
      this.jwtService,
      this.dataSource,
      token,
    );

    // Rol y empresa salen de la base, no del token: un cambio de rol o de
    // empresa rige desde la request siguiente y no cuando el token vence.
    request.user = {
      ...payload,
      id: state.id,
      role: state.role,
      companyId: state.companyId,
      mustChangePassword: state.mustChangePassword,
      mfaSetupRequired: mfaSetupRequired(state),
    };

    // Momento en que el token verificado se convierte en aislamiento: a
    // partir de acá todos los repositorios filtran por esta empresa sin que
    // los servicios tengan que hacer nada.
    // El superadmin es el único rol sin empresa: opera sobre todas. Se marca
    // el contexto como de plataforma de forma EXPLÍCITA, para que el
    // privilegio no se confunda nunca con un token incompleto.
    if (state.role === Role.SUPERADMIN) {
      setSystemContext(state.id);
    } else if (state.companyId) {
      setTenantContext(state.companyId, state.id);

      // El corte de retención se resuelve una vez por request y viaja en el
      // contexto: el query builder se arma de forma sincrónica y no puede
      // esperar una consulta del plan en el momento de filtrar.
      // El plan sale de la caché de 60s, así que no es un SELECT por request.
      const plan = await this.planContext.obtener(state.companyId);
      setRetentionCutoff(calcularCorteRetencion(plan?.limits?.retentionMonths));
    } else {
      // Un usuario de empresa sin empresa no puede operar: sin esto quedaría
      // sin contexto y los repositorios no filtrarían.
      throw new UnauthorizedException();
    }

    return true;
  }

  private extractTokenFromHeader(request: Request) {
    const [type, token] = request.headers.authorization?.split(' ') ?? [];
    return type === 'Bearer' ? token : undefined;
  }
}
