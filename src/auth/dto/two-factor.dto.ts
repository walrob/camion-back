import { Transform } from 'class-transformer';
import { IsString, Length, MinLength } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** Código de la app (6 dígitos) o uno de recuperación (xxxx-xxxx). */
export class TwoFactorCodeDto {
  @IsString()
  @Length(6, 12, { message: 'Ingresá el código de 6 dígitos de tu app.' })
  @Transform(trim)
  code: string;
}

/** Segundo paso del login: el token que devolvió `auth/login` y el código. */
export class TwoFactorLoginDto extends TwoFactorCodeDto {
  @IsString()
  token: string;
}

export class TwoFactorDisableDto extends TwoFactorCodeDto {
  @IsString()
  @MinLength(1)
  password: string;
}
