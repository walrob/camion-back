import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';
import { normalizeEmail } from 'src/common/utils/normalize-email';

export class LoginDto {
  @IsEmail()
  @normalizeEmail()
  email: string;

  // Sin mínimo de largo: las contraseñas anteriores a la regla de 10
  // caracteres siguen sirviendo para entrar. Tampoco se recorta: los espacios
  // son parte de la contraseña.
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  password: string;
}
