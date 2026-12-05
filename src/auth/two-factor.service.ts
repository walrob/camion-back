import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { DataSource, Repository } from 'typeorm';
import * as bcryptjs from 'bcryptjs';
import { User } from 'src/users/entities/user.entity';
import { decrypt, encrypt, isEncryptionConfigured } from 'src/common/utils/crypto.util';
import {
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  looksLikeRecoveryCode,
  otpauthUri,
  verifyTotp,
} from './totp.util';

type TotpUser = Pick<
  User,
  | 'id'
  | 'email'
  | 'password'
  | 'totpSecret'
  | 'totpEnabledAt'
  | 'totpLastStep'
  | 'totpRecoveryCodes'
>;

const TOTP_FIELDS: (keyof TotpUser)[] = [
  'id',
  'email',
  'password',
  'totpSecret',
  'totpEnabledAt',
  'totpLastStep',
  'totpRecoveryCodes',
];

/**
 * Verificación en dos pasos (portada de Aturna y DataHilo): alta (secreto + QR),
 * confirmación con el primer código, baja y chequeo del código en el login.
 * Es opcional para todos y obligatoria para el superadmin (ver AccountSetupGuard).
 *
 * El secreto se guarda cifrado con ENCRYPTION_KEY. Sin esa clave en el .env no
 * se puede activar (y tampoco se exige al superadmin), para no dejar a nadie
 * afuera por una variable que falta.
 */
@Injectable()
export class TwoFactorService {
  constructor(private readonly dataSource: DataSource) {}

  private get users(): Repository<User> {
    return this.dataSource.getRepository(User);
  }

  private async load(userId: string): Promise<TotpUser> {
    const user = userId
      ? await this.users.findOne({ where: { id: userId }, select: TOTP_FIELDS })
      : null;
    if (!user) throw new BadRequestException('No se encontró el usuario.');
    return user;
  }

  private assertAvailable() {
    if (!isEncryptionConfigured()) {
      throw new ServiceUnavailableException(
        'La verificación en dos pasos no está disponible en este momento. Escribinos a soporte.',
      );
    }
  }

  async status(userId: string) {
    const user = await this.load(userId);
    const remaining = user.totpRecoveryCodes
      ? (JSON.parse(user.totpRecoveryCodes) as string[]).length
      : 0;
    return {
      available: isEncryptionConfigured(),
      enabled: !!user.totpEnabledAt,
      enabledAt: user.totpEnabledAt,
      recoveryCodesLeft: remaining,
    };
  }

  /** Paso 1: secreto nuevo. Queda guardado (cifrado) pero inactivo hasta confirmarlo. */
  async setup(userId: string) {
    this.assertAvailable();
    const user = await this.load(userId);
    if (user.totpEnabledAt) {
      throw new BadRequestException('La verificación en dos pasos ya está activa.');
    }
    const secret = generateTotpSecret();
    await this.users.update(user.id, { totpSecret: encrypt(secret), totpLastStep: null });
    return { secret, otpauthUri: otpauthUri(secret, user.email) };
  }

  /** Paso 2: el primer código prueba que la app quedó bien configurada. */
  async enable(userId: string, code: string) {
    this.assertAvailable();
    const user = await this.load(userId);
    if (user.totpEnabledAt) {
      throw new BadRequestException('La verificación en dos pasos ya está activa.');
    }
    if (!user.totpSecret) {
      throw new BadRequestException('Primero escaneá el código QR.');
    }
    const step = verifyTotp(decrypt(user.totpSecret), code);
    if (step === null) {
      throw new BadRequestException(
        'El código no es correcto. Revisá la hora del celular y probá con el próximo.',
      );
    }
    const recoveryCodes = generateRecoveryCodes();
    await this.users.update(user.id, {
      totpEnabledAt: new Date(),
      totpLastStep: step,
      totpRecoveryCodes: JSON.stringify(recoveryCodes.map(hashRecoveryCode)),
    });
    return { recoveryCodes, email: user.email };
  }

  /** Baja: pide la contraseña y un código, para que no la apague quien encontró una sesión abierta. */
  async disable(userId: string, password: string, code: string) {
    const user = await this.load(userId);
    if (!user.totpEnabledAt) {
      throw new BadRequestException('La verificación en dos pasos no está activa.');
    }
    const passwordOk = await bcryptjs.compare(password ?? '', user.password);
    if (!passwordOk || !(await this.verifyCode(user, code))) {
      throw new BadRequestException('La contraseña o el código no son correctos.');
    }
    await this.clear(user.id);
    return { email: user.email };
  }

  /** Código del login: de la app o uno de recuperación (que se consume). */
  async verifyLoginCode(userId: string, code: string): Promise<boolean> {
    const user = await this.load(userId);
    if (!user.totpEnabledAt) return false;
    return this.verifyCode(user, code);
  }

  private async clear(userId: string) {
    await this.users.update(userId, {
      totpSecret: null,
      totpEnabledAt: null,
      totpLastStep: null,
      totpRecoveryCodes: null,
    });
  }

  private async verifyCode(user: TotpUser, code: string): Promise<boolean> {
    if (looksLikeRecoveryCode(code)) {
      const hashes: string[] = user.totpRecoveryCodes
        ? (JSON.parse(user.totpRecoveryCodes) as string[])
        : [];
      const hash = hashRecoveryCode(code);
      if (!hashes.includes(hash)) return false;
      await this.users.update(user.id, {
        totpRecoveryCodes: JSON.stringify(hashes.filter((h) => h !== hash)),
      });
      return true;
    }
    if (!user.totpSecret) return false;
    const step = verifyTotp(decrypt(user.totpSecret), code, user.totpLastStep ?? null);
    if (step === null) return false;
    await this.users.update(user.id, { totpLastStep: step });
    return true;
  }
}
