import { IsEmail, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { COMPANY_ROLES, Role } from 'src/common/enums/role.enum';
import { normalizeEmail } from 'src/common/utils/normalize-email';

export class CreateInviteDto {
  @IsEmail({}, { message: 'El email no es válido.' })
  @normalizeEmail()
  email: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @IsIn(COMPANY_ROLES, { message: 'Rol inválido.' })
  role: Role;
}
