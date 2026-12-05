import {
  IsDateString,
  IsEmail,
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import { EmployeePosition } from 'src/common/enums/employeePosition.enum';
import { COMPANY_ROLES, Role } from 'src/common/enums/role.enum';
import { normalizeEmail } from 'src/common/utils/normalize-email';
import {
  PASSWORD_LENGTH_MESSAGE,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from 'src/auth/password-policy.util';

export class CreateEmployeeDto {
  @IsString()
  @IsNotEmpty()
  firstName: string;

  @IsString()
  @IsNotEmpty()
  lastName: string;

  @IsString()
  @IsNotEmpty()
  documentId: string;

  // Vincular una cuenta de acceso ya existente.
  @IsUUID()
  @IsOptional()
  userId?: string;

  // ─── Alta de cuenta de acceso (opcional) ───
  // Si se envían email + password (y no userId), se crea el User y se vincula.
  // El rol se deriva del puesto (POSITION_ROLE) salvo que se indique `role`.
  @IsEmail()
  @normalizeEmail()
  @IsOptional()
  email?: string;

  @IsString()
  @MinLength(PASSWORD_MIN_LENGTH, { message: PASSWORD_LENGTH_MESSAGE })
  @MaxLength(PASSWORD_MAX_LENGTH, { message: PASSWORD_LENGTH_MESSAGE })
  @IsOptional()
  password?: string;

  @IsIn(COMPANY_ROLES, { message: 'Rol inválido.' })
  @IsOptional()
  role?: Role;

  @IsDateString()
  @IsOptional()
  birthDate?: string;

  // Del catálogo de la empresa: lo valida el servicio (CONFIGURACION §5).
  @IsString()
  @IsOptional()
  position?: string;

  /**
   * Fecha de ingreso. Genera automáticamente el movimiento de alta (HIRE) que
   * inicia el historial laboral. `employmentStatus` y `terminationDate` no se
   * cargan a mano: se derivan de los movimientos (`POST /hr/movements`).
   */
  @IsDateString()
  @IsOptional()
  hireDate?: string;

  @IsString()
  @IsOptional()
  phone?: string;

  @IsString()
  @IsOptional()
  address?: string;

  @IsString()
  @IsOptional()
  emergencyContactName?: string;

  @IsString()
  @IsOptional()
  emergencyContactPhone?: string;

  @IsString()
  @IsOptional()
  photoKey?: string;

  @IsString()
  @IsOptional()
  notes?: string;
}
