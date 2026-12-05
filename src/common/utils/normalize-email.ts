import { Transform } from 'class-transformer';

/**
 * Email sin espacios y en minúsculas. Va en todos los DTOs que reciben un email
 * de cuenta (login, alta, invitación, recuperar contraseña): si no, "Ana@x.com"
 * y "ana@x.com" serían dos cuentas, o una que no se encuentra al entrar.
 */
export const normalizeEmail = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  );
