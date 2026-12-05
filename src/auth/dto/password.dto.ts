import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';
import { normalizeEmail } from 'src/common/utils/normalize-email';
import {
  PASSWORD_LENGTH_MESSAGE,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '../password-policy.util';

/** Cambio de contraseña con sesión: el usuario sale del token, no del body. */
export class PasswordDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  passwordCurrent: string;

  @IsString()
  @MinLength(PASSWORD_MIN_LENGTH, { message: PASSWORD_LENGTH_MESSAGE })
  @MaxLength(PASSWORD_MAX_LENGTH, { message: PASSWORD_LENGTH_MESSAGE })
  passwordNew: string;
}

export class EmailDto {
  @IsEmail({}, { message: 'El email no es válido.' })
  @normalizeEmail()
  email: string;
}

export class ResetPasswordDto {
  @IsString()
  @MaxLength(2000)
  token: string;

  @IsString()
  @MinLength(PASSWORD_MIN_LENGTH, { message: PASSWORD_LENGTH_MESSAGE })
  @MaxLength(PASSWORD_MAX_LENGTH, { message: PASSWORD_LENGTH_MESSAGE })
  newPassword: string;
}

export class TokenDto {
  @IsString()
  @MaxLength(2000)
  token: string;
}
