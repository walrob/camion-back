import { DataSource } from 'typeorm';
import { User } from 'src/users/entities/user.entity';
import { Role } from 'src/common/enums/role.enum';
import { isEncryptionConfigured } from 'src/common/utils/crypto.util';

/**
 * Estado de la cuenta que el AuthGuard revisa en cada request: versión de las
 * sesiones, bloqueo, contraseña temporal y verificación en dos pasos.
 *
 * Con caché corta (10 s) para no sumar un SELECT por request. Todo lo que
 * cambia ese estado (cambiar la contraseña, bloquear, dar de baja) llama a
 * `forgetSessionState`, así que el corte es inmediato: la API corre en un solo
 * proceso (PM2 en modo fork, ver ecosystem.config.cjs).
 */
export interface SessionState {
  id: string;
  role: Role;
  companyId: string | null;
  tokenVersion: number;
  blocked: boolean;
  mustChangePassword: boolean;
  totpEnabledAt: Date | null;
}

const TTL_MS = 10_000;
const MAX_ENTRIES = 5_000;
const cache = new Map<string, { state: SessionState | null; at: number }>();

export async function loadSessionState(
  dataSource: DataSource,
  userId: string,
): Promise<SessionState | null> {
  const hit = cache.get(userId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.state;

  // Repositorio común (no el de empresa) y sin depender del contexto: el
  // superadmin no tiene empresa y el usuario se busca antes de fijarla.
  const user = await dataSource.getRepository(User).findOne({
    where: { id: userId },
    select: [
      'id',
      'role',
      'companyId',
      'tokenVersion',
      'blocked',
      'mustChangePassword',
      'totpEnabledAt',
    ],
  });
  const state: SessionState | null = user
    ? {
        id: user.id,
        role: user.role,
        companyId: user.companyId ?? null,
        tokenVersion: user.tokenVersion ?? 0,
        blocked: !!user.blocked,
        mustChangePassword: !!user.mustChangePassword,
        totpEnabledAt: user.totpEnabledAt ?? null,
      }
    : null;

  if (cache.size >= MAX_ENTRIES) cache.clear();
  cache.set(userId, { state, at: Date.now() });
  return state;
}

export function forgetSessionState(userId: string): void {
  cache.delete(userId);
}

/**
 * El superadmin tiene que tener la verificación en dos pasos: su cuenta ve
 * todas las empresas. Sin ENCRYPTION_KEY no se puede activar, así que tampoco
 * se exige (para no dejar a nadie afuera por una variable que falta).
 */
export function mfaSetupRequired(state: Pick<SessionState, 'role' | 'totpEnabledAt'>): boolean {
  return state.role === Role.SUPERADMIN && !state.totpEnabledAt && isEncryptionConfigured();
}
