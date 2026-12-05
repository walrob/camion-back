import { PartialType } from '@nestjs/mapped-types';
import { CreateUserDto } from './create-user.dto';
import { IsDate, IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * Cambios internos sobre la cuenta (no llega de ningún body: lo arman los
 * servicios). Incluye los campos de seguridad que nunca se exponen.
 */
export class UpdateUserDto extends PartialType(CreateUserDto) {
  @IsOptional()
  @IsDate()
  lastConnection?: Date;

  failedLoginCount?: number;
  loginLockedUntil?: Date | null;
  emailVerifiedAt?: Date;
}

export class UpdateProfileDto {
  @IsString()
  @MaxLength(120)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string;

  @IsOptional()
  @IsString()
  profileImage?: string;
}
