import { IsEmail, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { COMPANY_ROLES, Role } from 'src/common/enums/role.enum';
import { normalizeEmail } from 'src/common/utils/normalize-email';
import {
  PASSWORD_LENGTH_MESSAGE,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '../password-policy.util';

export class CreateOperatorDto {
  @IsEmail()
  @normalizeEmail()
  email: string;

  @IsString()
  @MaxLength(120)
  name: string;

  /** Temporal: el usuario la tiene que cambiar al primer ingreso. */
  @IsString()
  @MinLength(PASSWORD_MIN_LENGTH, { message: PASSWORD_LENGTH_MESSAGE })
  @MaxLength(PASSWORD_MAX_LENGTH, { message: PASSWORD_LENGTH_MESSAGE })
  password: string;

  @IsOptional()
  @IsIn(COMPANY_ROLES, { message: 'Rol inválido.' })
  role?: Role;
}
