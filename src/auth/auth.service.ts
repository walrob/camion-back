import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as bcryptjs from 'bcryptjs';
import { Company } from 'src/companies/entities/company.entity';
import { PlanContextService } from 'src/plans/plan-context.service';
import { UsersService } from 'src/users/users.service';
import { Role } from 'src/common/enums/role.enum';
import { PasswordDto } from './dto/password.dto';
import { ActiveUserInterface } from 'src/common/interfaces/active-user.interface';
import { LoginDto } from './dto/login.dto';
import { CreateOperatorDto } from './dto/create-operator.dto';
import { LimitsService } from 'src/plans/limits.service';
import { EmailService } from 'src/notifications/email/email.service';
import { isLoginLocked, lockUntilAfterFailure, UnknownEmailAttempts } from './login-lock.util';
import { assertNewPassword } from './password-policy.util';
import { TwoFactorService } from './two-factor.service';
import { mfaSetupRequired } from './session-state';
import { SessionTokenPayload } from './guard/auth.guard';
import { runAsSystem } from 'src/common/tenant/tenant-context';
import { StorageService } from 'src/common/storage/storage.service';

/**
 * Vigencia del link de la foto de perfil. El front lo guarda con la sesión y lo
 * renueva en cada `GET /auth/session`; vencido, muestra el avatar por defecto.
 */
const AVATAR_URL_TTL = 12 * 60 * 60;

/**
 * Motivo de rechazo del login cuando falta confirmar la casilla.
 *
 * Es una constante porque el front la compara para decidir si ofrece el botón
 * de reenvío: un `includes` sobre un texto suelto se rompe en silencio la
 * primera vez que alguien corrige una coma.
 */
export const EMAIL_SIN_VERIFICAR =
  'Falta confirmar tu correo. Revisá tu casilla —también el correo no deseado— ' +
  'o pedí que te reenviemos el mensaje.';

/** Cuántas horas vale el link de confirmación. */
export const HORAS_DE_VERIFICACION = 24;

/**
 * Marca del token de confirmación.
 *
 * Sin ella, un token de sesión cualquiera pasaría por token de verificación:
 * los firma la misma clave y ambos llevan `sub`.
 */
export const PROPOSITO_VERIFICACION = 'verify-email';

/** Marca del token de restablecer la contraseña (ver forgotPassword). */
export const PROPOSITO_RESET = 'reset-password';

/** Mismo mensaje para email y contraseña: no revela qué emails tienen cuenta. */
export const CREDENCIALES_INVALIDAS = 'Email o contraseña incorrectos.';

/** Código del login trabado por intentos fallidos. */
export const LOGIN_LOCKED = 'LOGIN_LOCKED';
const MENSAJE_BLOQUEO =
  'Hubo demasiados intentos fallidos. Esperá unos minutos o restablecé tu contraseña.';

const MENSAJE_FORGOT =
  'Si el email está registrado, te enviamos un link para restablecer la contraseña.';

/**
 * Hash de una contraseña cualquiera: con un email sin cuenta bcrypt corre
 * igual, así el tiempo de respuesta no revela qué emails existen.
 */
const DUMMY_HASH = bcryptjs.hashSync('sin-cuenta-de-camionex', 10);

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  /** Intentos con emails sin cuenta: se traban igual, para no revelar cuáles existen. */
  private readonly unknownAttempts = new UnknownEmailAttempts();

  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    @InjectRepository(Company)
    private readonly companiesRepository: Repository<Company>,
    private readonly planContext: PlanContextService,
    private readonly limitsService: LimitsService,
    private readonly email: EmailService,
    private readonly twoFactor: TwoFactorService,
    private readonly storage: StorageService,
  ) {}

  /**
   * Link temporal a la foto de perfil. El bucket es privado: la key sola no
   * sirve para mostrarla. Si S3 falla, la sesión sigue sin foto.
   */
  private async avatarUrl(key?: string | null): Promise<string | null> {
    if (!key) return null;
    try {
      return await this.storage.getPresignedUrl(key, AVATAR_URL_TTL);
    } catch (err) {
      this.logger.warn(`No se pudo firmar la foto de perfil: ${(err as Error).message}`);
      return null;
    }
  }

  // ── Confirmación de la casilla ───────────────────────────────────────────

  /**
   * Manda (o vuelve a mandar) el mail de confirmación.
   *
   * **Responde igual exista o no la cuenta, y esté o no verificada.** Un
   * endpoint público que distingue los casos es un padrón de direcciones
   * registradas servido gratis a cualquiera.
   */
  async enviarVerificacion(email: string): Promise<{ message: string }> {
    const respuesta = {
      message:
        'Si la dirección corresponde a una cuenta sin confirmar, te enviamos ' +
        'el mensaje.',
    };

    const user = await this.usersService.findOneByEmail(email);
    if (!user || user.emailVerifiedAt) return respuesta;

    const token = this.jwtService.sign(
      { sub: user.id, proposito: PROPOSITO_VERIFICACION },
      { expiresIn: `${HORAS_DE_VERIFICACION}h` },
    );

    try {
      await this.email.sendVerificacionEmail(user.email, {
        token,
        nombre: user.name,
        horas: HORAS_DE_VERIFICACION,
      });
    } catch (e) {
      // El alta ya está hecha: tumbarla porque el SMTP falló obligaría a
      // repetirla y el email quedaría ocupado por la cuenta a medio crear.
      this.logger.error(`No se pudo enviar la verificación a un usuario (${user.id}): ${String(e)}`);
    }

    return respuesta;
  }

  /**
   * Confirma la casilla a partir del token del mail.
   *
   * El `proposito` del payload no es decorativo: sin él, **el token de sesión
   * de cualquier usuario serviría como token de verificación**, porque los dos
   * los firma la misma clave y los dos llevan un `sub`.
   */
  async verificarEmail(token: string): Promise<{ email: string }> {
    let payload: { sub?: string; proposito?: string };

    try {
      payload = this.jwtService.verify(token);
    } catch {
      throw new BadRequestException(
        'El enlace venció o no es válido. Pedí que te lo reenviemos.',
      );
    }

    if (payload.proposito !== PROPOSITO_VERIFICACION || !payload.sub) {
      throw new BadRequestException('El enlace no es válido.');
    }

    const user = await this.usersService.findOneById(payload.sub);
    if (!user) throw new BadRequestException('El enlace no es válido.');

    // Reusar el link no puede ser un error: el cliente de correo que
    // pre-visita los enlaces ya lo consumió una vez antes de que la persona
    // llegue a tocarlo.
    if (!user.emailVerifiedAt) {
      await this.usersService.update(user.id, { emailVerifiedAt: new Date() });
    }

    return { email: user.email };
  }

  /**
   * Empresa, plan, features y límites vigentes del usuario.
   *
   * Se resuelve contra la base en cada llamada (con la caché corta de
   * `PlanContextService`), no desde el token: es lo que permite que un cambio de
   * plan se refleje sin que el usuario tenga que volver a entrar.
   */
  async getSession(user: ActiveUserInterface) {
    const company = await this.companiesRepository.findOne({
      where: { id: user.companyId },
      select: {
        id: true,
        name: true,
        slug: true,
        status: true,
        trialEndsAt: true,
        logoUrl: true,
        primaryColor: true,
        // El middleware del front lo usa para llevar a una empresa nueva por la
        // carga inicial en vez de dejarla frente a un sistema vacío.
        onboardingStep: true,
      },
    });

    const plan = await this.planContext.obtener(user.companyId);

    // El consumo de almacenamiento viaja en la sesión para que el front pueda
    // mostrarlo antes de que el cliente choque el tope: un límite que sólo se
    // descubre cuando falla una subida se percibe como una falla del producto.
    const storage = await this.limitsService.estadoStorage(user.companyId);

    return {
      company,
      plan: plan
        ? { code: plan.planCode, name: plan.planName }
        : null,
      features: plan?.features ?? [],
      limits: plan?.limits ?? null,
      storage,
      // Lo que el front necesita para mandar a la pantalla que corresponde
      // (contraseña temporal, 2FA del superadmin). El back lo aplica igual.
      account: {
        mustChangePassword: !!user.mustChangePassword,
        mfaSetupRequired: !!user.mfaSetupRequired,
        avatar: await this.avatarUrl((await this.usersService.findOneById(user.id))?.profileImage),
      },
    };
  }

  // ── Login ────────────────────────────────────────────────────────────────

  /**
   * Valida credenciales. Devuelve la sesión o, con la verificación en dos pasos
   * activa, un token corto que sólo sirve para mandar el código.
   *
   * - Mismo mensaje y mismo costo (bcrypt) exista o no el email (auditoría 1.2).
   * - Bloqueo progresivo por cuenta, también para emails sin cuenta (1.3).
   */
  async validateUser({ email, password }: LoginDto) {
    const normalizado = email.trim().toLowerCase();
    const user = await this.usersService.findOneByEmailWithPassword(normalizado);
    const invalidas = new UnauthorizedException(CREDENCIALES_INVALIDAS);
    const trabado = new UnauthorizedException({ message: MENSAJE_BLOQUEO, error: LOGIN_LOCKED });

    const passwordOk = await bcryptjs.compare(password, user?.password ?? DUMMY_HASH);
    if (!user) {
      if (this.unknownAttempts.isLocked(normalizado)) throw trabado;
      this.unknownAttempts.registerFailure(normalizado);
      throw invalidas;
    }

    // Mientras dura el bloqueo ni la contraseña correcta entra: si no, el
    // bloqueo sólo le avisaría al atacante cuándo acertó.
    const seguridad = await this.usersService.findSecurityState(user.id);
    if (isLoginLocked(seguridad?.loginLockedUntil)) throw trabado;
    if (!passwordOk) {
      await this.registrarFallo(user.id, user.email, seguridad?.failedLoginCount ?? 0);
      throw invalidas;
    }
    if (seguridad?.failedLoginCount) {
      await this.usersService.update(user.id, { failedLoginCount: 0, loginLockedUntil: null });
    }

    if (user.blocked) throw new UnauthorizedException('Usuario bloqueado.');

    // La casilla sin confirmar frena el acceso (riesgo R6.1). Se verifica
    // DESPUÉS de la contraseña a propósito: hacerlo antes le contaría a
    // cualquiera qué direcciones tienen cuenta sin verificar.
    if (!user.emailVerifiedAt) {
      throw new UnauthorizedException(EMAIL_SIN_VERIFICAR);
    }

    if (!user.companyId) {
      throw new UnauthorizedException('El usuario no tiene empresa asignada.');
    }

    // La contraseña sola no alcanza: el token sólo sirve para mandar el código.
    if (user.totpEnabledAt) {
      return {
        mfaRequired: true as const,
        mfaToken: await this.jwtService.signAsync(
          { id: user.id, mfa: true, tv: seguridad?.tokenVersion ?? 0 },
          { expiresIn: '5m' },
        ),
      };
    }

    return this.emitirSesion(user.id, { actualizarConexion: true });
  }

  /** Segundo paso del login con 2FA: el código de la app o uno de recuperación. */
  async completeMfaLogin(mfaToken: string, code: string) {
    const vencido = () =>
      new UnauthorizedException('El código venció. Volvé a ingresar tu email y contraseña.');
    let payload: { id?: string; mfa?: boolean; tv?: number };
    try {
      payload = await this.jwtService.verifyAsync(mfaToken);
    } catch {
      throw vencido();
    }
    if (!payload?.mfa || !payload.id) throw vencido();

    const user = await this.usersService.findOneByIdWithPassword(payload.id);
    const seguridad = await this.usersService.findSecurityState(payload.id);
    if (!user || !seguridad || (payload.tv ?? 0) !== (seguridad.tokenVersion ?? 0)) {
      throw vencido();
    }
    if (user.blocked) throw new UnauthorizedException('Usuario bloqueado.');

    // Los 6 dígitos se adivinan por fuerza bruta si nadie lo frena: cuentan
    // como intentos fallidos del login y traban la cuenta igual.
    if (isLoginLocked(seguridad.loginLockedUntil)) {
      throw new UnauthorizedException({ message: MENSAJE_BLOQUEO, error: LOGIN_LOCKED });
    }
    if (!(await this.twoFactor.verifyLoginCode(user.id, code))) {
      await this.registrarFallo(user.id, user.email, seguridad.failedLoginCount ?? 0);
      throw new UnauthorizedException('El código no es correcto.');
    }
    if (seguridad.failedLoginCount) {
      await this.usersService.update(user.id, { failedLoginCount: 0, loginLockedUntil: null });
    }
    return this.emitirSesion(user.id, { actualizarConexion: true });
  }

  /**
   * Única fuente del token de sesión y de los datos del usuario que el front
   * guarda: la usan el login, el segundo paso y el cambio de contraseña.
   */
  private async emitirSesion(userId: string, { actualizarConexion = false } = {}) {
    const user = await this.usersService.findOneById(userId);
    if (!user || user.blocked) throw new UnauthorizedException();
    const seguridad = await this.usersService.findSecurityState(userId);
    const company = await this.companiesRepository.findOne({
      where: { id: user.companyId },
      select: { id: true, status: true },
    });

    if (actualizarConexion) {
      await this.usersService.update(user.id, { lastConnection: new Date() });
    }

    // `companyId` es lo que después alimenta el contexto de empresa de cada
    // request (el AuthGuard lo vuelve a leer de la base). `tv` corta el token en
    // cuanto se cambia la contraseña o se bloquea la cuenta.
    const payload: SessionTokenPayload = {
      id: user.id,
      companyId: user.companyId,
      status: company?.status,
      role: user.role,
      tv: seguridad?.tokenVersion ?? 0,
    };
    const token = await this.jwtService.signAsync(payload);
    const decoded = this.jwtService.decode(token) as { exp: number };

    return {
      token,
      expiresAt: new Date(decoded.exp * 1000),
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        avatar: await this.avatarUrl(user.profileImage),
        isTemplateDark: user.isTemplateDark,
        mustChangePassword: !!user.mustChangePassword,
        mfaEnabled: !!user.totpEnabledAt,
        mfaSetupRequired: mfaSetupRequired({ role: user.role, totpEnabledAt: user.totpEnabledAt }),
      },
    };
  }

  // ── Verificación en dos pasos ────────────────────────────────────────────

  async enableTwoFactor(userId: string, code: string) {
    const { recoveryCodes, email } = await this.twoFactor.enable(userId, code);
    void this.avisar(() => this.email.sendTwoFactorChanged(email, true));
    return { recoveryCodes };
  }

  async disableTwoFactor(userId: string, password: string, code: string) {
    const user = await this.usersService.findOneById(userId);
    if (user?.role === Role.SUPERADMIN) {
      throw new BadRequestException(
        'La cuenta de superadmin tiene que tener la verificación en dos pasos.',
      );
    }
    const { email } = await this.twoFactor.disable(userId, password, code);
    void this.avisar(() => this.email.sendTwoFactorChanged(email, false));
    return { enabled: false };
  }

  // ── Contraseña ───────────────────────────────────────────────────────────

  /**
   * Cambio con sesión (auditoría 1.5): el usuario sale del token, no de un email
   * en el body. Cierra todas las sesiones (sube la versión) y le devuelve a
   * ésta una nueva, para que siga trabajando. Sirve también para reemplazar la
   * contraseña temporal del primer ingreso.
   */
  async changePassword(active: ActiveUserInterface, { passwordCurrent, passwordNew }: PasswordDto) {
    const user = await this.usersService.findOneByIdWithPassword(active.id);
    if (!user) throw new UnauthorizedException();

    const ok = await bcryptjs.compare(passwordCurrent, user.password);
    if (!ok) throw new BadRequestException('La contraseña actual no es correcta.');
    if (passwordCurrent === passwordNew) {
      throw new BadRequestException('La contraseña nueva tiene que ser distinta de la actual.');
    }
    await assertNewPassword(passwordNew, user.email);

    await this.usersService.update(user.id, {
      password: await bcryptjs.hash(passwordNew, 10),
      mustChangePassword: false,
    });
    await this.usersService.bumpTokenVersion(user.id);
    void this.avisar(() => this.email.sendPasswordChanged(user.email));

    return {
      message: 'Contraseña actualizada. Se cerraron tus sesiones en otros dispositivos.',
      session: await this.emitirSesion(user.id),
    };
  }

  /**
   * Manda el link de restablecer por email y **nunca devuelve el token**
   * (auditoría 0.1). La respuesta es la misma exista o no el email.
   */
  async forgotPassword(email: string) {
    const respuesta = { message: MENSAJE_FORGOT };
    const user = await this.usersService.findOneByEmail(email);
    if (!user || user.blocked) return respuesta;

    const conPassword = await this.usersService.findOneByIdWithPassword(user.id);
    if (!conPassword) return respuesta;

    const token = await this.jwtService.signAsync(
      { sub: user.id, proposito: PROPOSITO_RESET },
      { secret: this.secretoReset(conPassword.password), expiresIn: '1h' },
    );

    try {
      await this.email.sendEmailResetPassword(user.email, token);
    } catch (e) {
      this.logger.error(`No se pudo enviar el link de restablecer (${user.id}): ${String(e)}`);
    }
    return respuesta;
  }

  /**
   * El token se firma con el secreto + el hash actual de la contraseña: en
   * cuanto la contraseña cambia, el link deja de valer (un solo uso). Con el
   * `proposito`, un link de confirmación de email no sirve acá.
   */
  async resetPassword(token: string, passwordNew: string) {
    const invalido = new BadRequestException('El link es inválido o venció. Pedí uno nuevo.');

    const decoded = this.jwtService.decode(token) as { sub?: string; proposito?: string } | null;
    if (!decoded?.sub || decoded.proposito !== PROPOSITO_RESET) throw invalido;

    const user = await this.usersService.findOneByIdWithPassword(decoded.sub);
    if (!user || user.blocked) throw invalido;

    try {
      await this.jwtService.verifyAsync(token, { secret: this.secretoReset(user.password) });
    } catch {
      throw invalido;
    }
    await assertNewPassword(passwordNew, user.email);

    await this.usersService.update(user.id, {
      password: await bcryptjs.hash(passwordNew, 10),
      mustChangePassword: false,
      // Probó que el email es suyo: el login vuelve a quedar libre.
      failedLoginCount: 0,
      loginLockedUntil: null,
    });
    // Cierra todas las sesiones, también la de quien haya entrado sin permiso.
    await this.usersService.bumpTokenVersion(user.id);
    void this.avisar(() => this.email.sendPasswordChanged(user.email));

    return {
      message: 'Contraseña actualizada. Ingresá con la nueva: se cerraron las sesiones abiertas.',
    };
  }

  async changeDarkUser(userId: string, dark: boolean) {
    await this.usersService.update(userId, { isTemplateDark: !!dark });
    return { userId };
  }

  // ── Usuarios de la empresa ───────────────────────────────────────────────

  async createUser(createOperatorDto: CreateOperatorDto, adminUser: ActiveUserInterface) {
    if (adminUser.role !== Role.ADMIN) {
      throw new UnauthorizedException('Solo los administradores pueden crear usuarios.');
    }

    // El email es único en toda la plataforma: se busca fuera del filtro de la
    // empresa, si no un email de otra empresa terminaba en un error de índice.
    const existing = await runAsSystem(() =>
      this.usersService.findOneByEmail(createOperatorDto.email),
    );
    if (existing) throw new ConflictException('Ya existe un usuario con este email.');

    // Los planes chicos no incluyen todos los roles: Control no tiene taller,
    // RRHH ni auditoría (MODELO-COMERCIAL §4.1). Los usuarios siguen siendo
    // ilimitados: lo que limita el plan es QUÉ rol puede tener, no cuántos.
    const rol = createOperatorDto.role ?? Role.DRIVER;
    await this.limitsService.assertRolPermitido(adminUser.companyId, rol);

    const newUser = await this.usersService.create({
      email: createOperatorDto.email,
      name: createOperatorDto.name,
      password: await bcryptjs.hash(createOperatorDto.password, 10),
      // Lo crea un administrador y le fija la contraseña: no hay casilla que
      // confirmar, la cuenta ya nace bajo la responsabilidad de la empresa.
      emailVerifiedAt: new Date(),
      // La contraseña la eligió el administrador: el usuario la cambia al entrar.
      mustChangePassword: true,
      role: rol,
    });

    if (rol === Role.ADMIN) {
      void this.avisarAdminNuevo(adminUser.companyId, newUser, adminUser.id);
    }

    return {
      id: newUser.id,
      email: newUser.email,
      name: newUser.name,
      role: newUser.role,
      message:
        'Usuario creado. Al ingresar por primera vez va a tener que cambiar la contraseña.',
    };
  }

  /**
   * Avisa a los demás administradores que hay uno nuevo (auditoría 3.8). Lo
   * usan también la aceptación de invitaciones y el alta desde RRHH.
   */
  async avisarAdminNuevo(
    companyId: string,
    nuevo: { id: string; name: string; email: string },
    porUserId?: string,
  ) {
    try {
      await runAsSystem(async () => {
        const company = await this.companiesRepository.findOne({
          where: { id: companyId },
          select: { id: true, name: true },
        });
        const por = porUserId ? await this.usersService.findOneById(porUserId) : null;
        const destinatarios = await this.usersService.adminRecipients(companyId, nuevo.id);
        await Promise.all(
          destinatarios.map((to) =>
            this.avisar(() =>
              this.email.sendAdminGranted(to, {
                empresa: company?.name ?? '',
                nombre: nuevo.name,
                email: nuevo.email,
                porQuien: por?.name ?? null,
              }),
            ),
          ),
        );
      });
    } catch (e) {
      this.logger.warn(`No se pudo avisar el alta de un administrador: ${String(e)}`);
    }
  }

  // ── Auxiliares ───────────────────────────────────────────────────────────

  /**
   * Intento fallido de una cuenta real: cada 5 seguidos traba el login (15 min,
   * 30, 60… hasta 24 h) y avisa al titular por email.
   */
  private async registrarFallo(userId: string, email: string, previos: number) {
    const failedLoginCount = previos + 1;
    const loginLockedUntil = lockUntilAfterFailure(failedLoginCount);
    await this.usersService.update(userId, {
      failedLoginCount,
      ...(loginLockedUntil && { loginLockedUntil }),
    });
    if (loginLockedUntil) {
      this.logger.warn(
        `Login trabado hasta ${loginLockedUntil.toISOString()} por intentos fallidos (usuario ${userId}).`,
      );
      void this.avisar(() =>
        this.email.sendLoginLocked(email, { hasta: loginLockedUntil, intentos: failedLoginCount }),
      );
    }
  }

  /** Los avisos de seguridad nunca rompen la operación que los dispara. */
  private async avisar(enviar: () => Promise<void>) {
    try {
      await enviar();
    } catch (error) {
      this.logger.warn(`No se pudo mandar un aviso de seguridad: ${String(error)}`);
    }
  }

  private secretoReset(passwordHash: string) {
    return `${this.configService.get<string>('JWT_SECRET')}${passwordHash}`;
  }
}
