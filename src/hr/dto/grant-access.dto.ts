import { IsEmail, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { COMPANY_ROLES, Role } from 'src/common/enums/role.enum';
import { normalizeEmail } from 'src/common/utils/normalize-email';
import {
  PASSWORD_LENGTH_MESSAGE,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from 'src/auth/password-policy.util';

/**
 * Acceso a la app para un legajo que se dio de alta sin cuenta. Mismos datos
 * que la sección "Acceso a la app" del alta.
 */
export class GrantAccessDto {
  @IsEmail()
  @normalizeEmail()
  email: string;

  /** Temporal: el empleado la tiene que cambiar al primer ingreso. */
  @IsString()
  @MinLength(PASSWORD_MIN_LENGTH, { message: PASSWORD_LENGTH_MESSAGE })
  @MaxLength(PASSWORD_MAX_LENGTH, { message: PASSWORD_LENGTH_MESSAGE })
  password: string;

  /** Si no viene, se deriva del puesto. */
  @IsIn(COMPANY_ROLES, { message: 'Rol inválido.' })
  @IsOptional()
  role?: Role;
}
