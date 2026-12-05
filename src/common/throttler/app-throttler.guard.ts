import { ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import {
  InjectThrottlerOptions,
  InjectThrottlerStorage,
  ThrottlerGuard,
  ThrottlerModuleOptions,
  ThrottlerStorage,
} from '@nestjs/throttler';

/**
 * Capas del límite global (los mismos valores que Aturna): ráfaga, sostenido
 * y largo. Los endpoints sensibles ajustan `medium` con @Throttle.
 */
export const THROTTLE_LAYERS = [
  { name: 'short', ttl: 1_000, limit: 5 },
  { name: 'medium', ttl: 60_000, limit: 80 },
  { name: 'long', ttl: 900_000, limit: 900 },
];

/**
 * Límite de llamadas de toda la aplicación. Se registra como `APP_GUARD` en
 * `AppModule`: sin ese registro, `ThrottlerModule.forRoot()` no intercepta nada.
 */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storageService: ThrottlerStorage,
    reflector: Reflector,
    private readonly jwtService: JwtService,
  ) {
    super(options, storageService, reflector);
  }

  /**
   * Qué se cuenta: el usuario si el token es válido, la IP si no.
   *
   *  - **Contar por IP a los usuarios autenticados sería un error.** Una oficina
   *    de diez personas sale a internet por una sola IP pública y se cortarían
   *    entre ellas.
   *  - **La firma se verifica.** Antes se contaba por el hash del header sin
   *    verificarlo, y un anónimo que mandaba un `Bearer` inventado distinto en
   *    cada request tenía un balde nuevo cada vez: se salteaba todos los
   *    límites, también los del login (auditoría 1.1). Un token que no valida
   *    —inventado, vencido, de otro propósito— cuenta por IP.
   *
   * El guard global corre antes que el AuthGuard de la ruta, por eso verifica
   * acá. `verifyAsync` es un HMAC: no toca la base.
   */
  protected async getTracker(req: Record<string, any>): Promise<string> {
    const userId = await this.verifiedUserId(req);
    return userId ? `user:${userId}` : `ip:${req?.ip ?? 'desconocida'}`;
  }

  private async verifiedUserId(req: Record<string, any>): Promise<string | null> {
    const [tipo, valor] = req?.headers?.authorization?.split(' ') ?? [];
    if (tipo !== 'Bearer' || !valor) return null;
    try {
      const payload = await this.jwtService.verifyAsync<{ id?: unknown }>(valor);
      return typeof payload?.id === 'string' ? payload.id : null;
    } catch {
      return null;
    }
  }

  /**
   * Se apaga con `THROTTLE_ENABLED=false`, para los tests de integración: los
   * casos e2e corren seguidos contra la misma instancia y superarían cualquier
   * techo razonable.
   */
  protected async shouldSkip(_context: ExecutionContext): Promise<boolean> {
    return process.env.THROTTLE_ENABLED === 'false';
  }
}
