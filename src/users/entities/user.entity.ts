import { Role } from 'src/common/enums/role.enum';
import {
  Column,
  DeleteDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
} from 'typeorm';
import { TenantEntity } from 'src/common/entities/tenant.entity';

@Entity()
export class User extends TenantEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @CreateDateColumn()
  createdAt: Date;

  @Column({ nullable: true })
  createdBy: string;

  @UpdateDateColumn()
  updatedAt: Date;

  @Column({ nullable: true })
  updatedBy: string;

  @DeleteDateColumn()
  deletedAt: Date;

  @Column({ nullable: true })
  deletedBy: string;

  /**
   * Único GLOBAL, no por empresa (decisión D1 del plan de conversión a SaaS).
   * Un usuario pertenece a UNA empresa por vez.
   *
   * Consecuencia asumida: si una persona deja la empresa A y entra a la B con
   * el mismo email, NO se da de alta un usuario nuevo — se reasigna el
   * existente cambiándole `companyId`. Así el histórico de la empresa A
   * (`createdBy`, viajes, rendiciones) sigue apuntando a un usuario válido.
   * La reasignación es una operación de superadmin: un admin de la empresa B no
   * debe poder reclamar el email de otra empresa por su cuenta.
   */
  @Column({ unique: true, nullable: false })
  email: string;

  @Column()
  name: string;

  @Column({ nullable: false, select: false })
  password: string;

  @Column({ nullable: true })
  profileImage: string;

  @Column({ nullable: true })
  phone: string;

  @Column({ default: false })
  isTemplateDark: boolean;

  @Column({ type: 'enum', enum: Role, default: Role.DRIVER })
  role: Role;

  @Column({ default: false })
  blocked: Boolean;

  /**
   * Usuario activo en la empresa actual (decisión D1).
   *
   * Es distinto de `blocked` (que es una sanción) y de `deletedAt` (que es una
   * baja lógica): `isActive: false` es el estado normal de quien ya no trabaja
   * en la empresa pero cuyo registro se conserva para que el histórico siga
   * teniendo a quién apuntar.
   */
  @Column({ default: true })
  isActive: boolean;

  @Column({ type: 'timestamp', nullable: true })
  lastConnection: Date;

  /**
   * Cuándo confirmó su dirección de correo. NULL = todavía no.
   *
   * Es la mitigación real de R6.1: el throttle encarece el alta masiva, pero
   * sólo la verificación la vuelve inútil, porque una casilla inventada nunca
   * llega a un tenant usable. Mientras esté en NULL el login se rechaza.
   *
   * Nace con fecha —no en NULL— en las cuentas donde el email ya está probado
   * por el propio flujo: quien acepta una invitación recibida por mail, y los
   * usuarios que crea el sistema (seeders).
   */
  @Column({ type: 'timestamp', nullable: true })
  emailVerifiedAt: Date | null;

  /**
   * No quiere recibir los emails de activación y re-enganche (link de baja al
   * pie de cada uno). Los transaccionales —contraseña, facturas, avisos de
   * cobro, la confirmación del correo— le siguen llegando.
   */
  @Column({ default: false })
  emailMarketingOptOut: boolean;

  @Column({ type: 'timestamp', nullable: true })
  emailMarketingOptOutAt: Date | null;

  // ── Seguridad de la cuenta (ver docs/AUDITORIA-SEGURIDAD.md del front) ────

  /**
   * Versión de las sesiones: va en cada token (`tv`) y el AuthGuard la compara
   * en cada request. Cambiar o restablecer la contraseña, bloquear, cambiar el
   * rol o dar de baja la suben, así que las sesiones abiertas se cortan.
   */
  @Column({ type: 'int', default: 0, select: false })
  tokenVersion: number;

  /** Intentos de login fallidos seguidos (ver login-lock.util). */
  @Column({ type: 'int', default: 0, select: false })
  failedLoginCount: number;

  /** Login trabado hasta esta fecha por intentos fallidos. */
  @Column({ type: 'timestamp', nullable: true, select: false })
  loginLockedUntil: Date | null;

  /**
   * Contraseña temporal puesta por un administrador (alta de usuario o acceso
   * desde RRHH): hasta cambiarla, el back sólo deja cambiarla y salir.
   */
  @Column({ default: false })
  mustChangePassword: boolean;

  /** Secreto TOTP cifrado con ENCRYPTION_KEY. Sin totpEnabledAt es un alta sin terminar. */
  @Column({ type: 'varchar', length: 255, nullable: true, select: false })
  totpSecret: string | null;

  @Column({ type: 'timestamp', nullable: true })
  totpEnabledAt: Date | null;

  /** Último paso de 30 s usado: un código no sirve dos veces. */
  @Column({ type: 'int', nullable: true, select: false })
  totpLastStep: number | null;

  /** Hashes (SHA-256, JSON) de los códigos de recuperación que quedan sin usar. */
  @Column({ type: 'text', nullable: true, select: false })
  totpRecoveryCodes: string | null;
}
