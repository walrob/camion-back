import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ActiveUser } from '../common/decorators/active-user.decorator';
import { ActiveUserInterface } from '../common/interfaces/active-user.interface';
import { AuthService } from './auth.service';
import { ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import { EmailDto, PasswordDto, ResetPasswordDto, TokenDto } from './dto/password.dto';
import { LoginDto } from './dto/login.dto';
import { Auth } from './decorators/auth.decorator';
import { Role } from '../common/enums/role.enum';
import { CreateOperatorDto } from './dto/create-operator.dto';
import { TwoFactorCodeDto, TwoFactorDisableDto, TwoFactorLoginDto } from './dto/two-factor.dto';
import { TwoFactorService } from './two-factor.service';
import { SetupAllowed } from './guard/account-setup.guard';
import { Captcha } from 'src/common/guards/captcha.guard';

/** Límite de los endpoints de cuenta: 3 por minuto por IP (auditoría 1.1). */
const CUENTA = { medium: { limit: 3, ttl: 60_000 } };

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly twoFactor: TwoFactorService,
  ) {}

  @HttpCode(HttpStatus.OK)
  @Throttle({ medium: { limit: 5, ttl: 60_000 } })
  @Captcha('login')
  @Post('login')
  login(@Body() loginDto: LoginDto) {
    return this.authService.validateUser(loginDto);
  }

  /** Segundo paso con verificación en dos pasos: token del login + código. */
  @HttpCode(HttpStatus.OK)
  @Throttle({ medium: { limit: 5, ttl: 60_000 } })
  @Post('login/2fa')
  loginTwoFactor(@Body() { token, code }: TwoFactorLoginDto) {
    return this.authService.completeMfaLogin(token, code);
  }

  /**
   * Situación comercial vigente de la empresa del usuario.
   *
   * El front la consulta al arrancar y cada tanto. Es un endpoint aparte del
   * login a propósito: el plan **no** viaja en el JWT (dura un día), así que un
   * cambio de plan tiene que poder reflejarse sin volver a loguearse.
   */
  @ApiBearerAuth()
  @Auth()
  @SetupAllowed()
  @Get('session')
  session(@ActiveUser() user: ActiveUserInterface) {
    return this.authService.getSession(user);
  }

  @ApiBearerAuth()
  @Auth(Role.ADMIN)
  @Post('create-user')
  createUser(@Body() createOperatorDto: CreateOperatorDto, @ActiveUser() user: ActiveUserInterface) {
    return this.authService.createUser(createOperatorDto, user);
  }

  /**
   * Cambio de contraseña con sesión (antes era público y servía de login
   * paralelo). También reemplaza la contraseña temporal del primer ingreso.
   */
  @ApiBearerAuth()
  @Auth()
  @SetupAllowed()
  @HttpCode(HttpStatus.OK)
  @Throttle(CUENTA)
  @Post('change-password')
  changePassword(@ActiveUser() user: ActiveUserInterface, @Body() passwordDto: PasswordDto) {
    return this.authService.changePassword(user, passwordDto);
  }

  @Auth()
  @SetupAllowed()
  @Post('change-dark')
  changeDarkUser(@ActiveUser() user: ActiveUserInterface, @Body() body: { dark: boolean }) {
    return this.authService.changeDarkUser(user.id, !!body?.dark);
  }

  @HttpCode(HttpStatus.OK)
  @Throttle(CUENTA)
  @Captcha('forgot_password')
  @Post('forgot-password')
  forgotPassword(@Body() { email }: EmailDto) {
    return this.authService.forgotPassword(email);
  }

  @HttpCode(HttpStatus.OK)
  @Throttle(CUENTA)
  @Post('reset-password')
  resetPassword(@Body() body: ResetPasswordDto) {
    return this.authService.resetPassword(body.token, body.newPassword);
  }

  // ── Verificación en dos pasos de la propia cuenta ──────────────────────────
  // Con @SetupAllowed: el superadmin que todavía no la tiene la tiene que
  // poder configurar.

  @ApiBearerAuth()
  @Auth()
  @SetupAllowed()
  @Get('2fa')
  twoFactorStatus(@ActiveUser() user: ActiveUserInterface) {
    return this.twoFactor.status(user.id);
  }

  @ApiBearerAuth()
  @Auth()
  @SetupAllowed()
  @HttpCode(HttpStatus.OK)
  @Throttle({ medium: { limit: 10, ttl: 60_000 } })
  @Post('2fa/setup')
  twoFactorSetup(@ActiveUser() user: ActiveUserInterface) {
    return this.twoFactor.setup(user.id);
  }

  @ApiBearerAuth()
  @Auth()
  @SetupAllowed()
  @HttpCode(HttpStatus.OK)
  @Throttle({ medium: { limit: 5, ttl: 60_000 } })
  @Post('2fa/enable')
  twoFactorEnable(@ActiveUser() user: ActiveUserInterface, @Body() { code }: TwoFactorCodeDto) {
    return this.authService.enableTwoFactor(user.id, code);
  }

  @ApiBearerAuth()
  @Auth()
  @SetupAllowed()
  @HttpCode(HttpStatus.OK)
  @Throttle({ medium: { limit: 5, ttl: 60_000 } })
  @Post('2fa/disable')
  twoFactorDisable(
    @ActiveUser() user: ActiveUserInterface,
    @Body() { password, code }: TwoFactorDisableDto,
  ) {
    return this.authService.disableTwoFactor(user.id, password, code);
  }

  /**
   * Confirma la casilla desde el link del mail. **Sin autenticación**: quien lo
   * usa todavía no puede entrar, que es justamente lo que viene a destrabar.
   */
  @HttpCode(HttpStatus.OK)
  @Post('verify-email')
  @Throttle({ medium: { limit: 20, ttl: 600_000 } })
  verifyEmail(@Body() { token }: TokenDto) {
    return this.authService.verificarEmail(token);
  }

  /**
   * Reenvía el mail de confirmación. Es un endpoint público que dispara
   * correos, o sea una herramienta gratuita para inundarle la casilla a un
   * tercero: 3 por minuto.
   */
  @HttpCode(HttpStatus.OK)
  @Post('resend-verification')
  @Throttle(CUENTA)
  resendVerification(@Body() { email }: EmailDto) {
    return this.authService.enviarVerificacion(email);
  }
}
