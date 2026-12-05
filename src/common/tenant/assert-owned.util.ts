import { BadRequestException } from '@nestjs/common';
import { ObjectLiteral, Repository } from 'typeorm';

/**
 * Corta si un id que llegó en el body no es de la empresa del usuario
 * (auditoría 2.8). Usa un repositorio de empresa (`TenantRepository`): el
 * `count` ya viene filtrado, así que un id de otra empresa cuenta 0, igual que
 * uno inexistente, y el mensaje no revela cuál de los dos es.
 */
export async function assertOwned<T extends ObjectLiteral>(
  repo: Repository<T>,
  id: string | null | undefined,
  label: string,
): Promise<void> {
  if (!id) return;
  const n = await repo.count({ where: { id } as never });
  if (!n) throw new BadRequestException(`${label} no existe.`);
}
