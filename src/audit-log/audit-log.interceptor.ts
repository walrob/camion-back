import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import { ActiveUserInterface } from 'src/common/interfaces/active-user.interface';
import { AuditLogService } from './audit-log.service';
import {
  auditActionFor,
  entityOf,
  firstId,
  HTTP_AUDIT,
  MAX_BODY_CHARS,
  redactAuditBody,
  routeSegments,
} from './audit-rules';

interface UploadedFileInfo {
  originalname?: string;
  size?: number;
}

interface AuditedRequest {
  method?: string;
  originalUrl?: string;
  url?: string;
  ip?: string;
  headers?: Record<string, unknown>;
  body?: unknown;
  query?: Record<string, unknown>;
  user?: ActiveUserInterface & { email?: string };
  file?: UploadedFileInfo;
  files?: UploadedFileInfo[] | Record<string, UploadedFileInfo[]>;
}

/**
 * Registro de auditoría de toda la API (auditoría 3.2; qué entra, en
 * audit-rules). Corre después de los guards, así que la request ya trae el
 * usuario. Sólo se registra lo que terminó bien: un intento rechazado no
 * cambió nada. Registrar nunca rompe la request (`registrar` no lanza).
 */
@Injectable()
export class AuditLogInterceptor implements NestInterceptor {
  constructor(private readonly auditLog: AuditLogService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<AuditedRequest>();
    const method = (req.method ?? '').toUpperCase();
    const segments = routeSegments(req.originalUrl ?? req.url ?? '');
    const action = auditActionFor(method, segments);
    if (!action) return next.handle();

    const metadata: Record<string, unknown> = { path: `${method} ${segments.join('/')}` };
    if (method !== 'GET' && req.body && typeof req.body === 'object' && Object.keys(req.body).length) {
      const body = JSON.stringify(redactAuditBody(req.body));
      metadata.body = body.length > MAX_BODY_CHARS ? `${body.slice(0, MAX_BODY_CHARS)}…` : body;
    }
    if (action === HTTP_AUDIT.EXPORT && req.query && Object.keys(req.query).length) {
      metadata.filtros = req.query;
    }
    const files = [
      ...(req.file ? [req.file] : []),
      ...(Array.isArray(req.files) ? req.files : Object.values(req.files ?? {}).flat()),
    ];
    if (files.length) {
      metadata.archivos = files.map((f) => ({ nombre: f.originalname, bytes: f.size }));
    }

    return next.handle().pipe(
      tap({
        next: () => {
          // Sin usuario (endpoints públicos: alta, invitación, reset) queda
          // igual, con la IP: también son escrituras.
          void this.auditLog.registrar(
            req.user ?? null,
            {
              action,
              companyId: empresaAfectada(req.user, segments),
              entityType: entityOf(segments),
              entityId: firstId(segments),
              metadata,
            },
            req as never,
          );
        },
      }),
    );
  }
}

/**
 * Empresa sobre la que se actuó. El superadmin no tiene empresa propia (la de
 * plataforma no cuenta): si la ruta nombra una empresa, se registra ésa.
 */
function empresaAfectada(
  user: ActiveUserInterface | undefined,
  segments: string[],
): string | null {
  if (!user) return null;
  if (user.role === 'superadmin') {
    const i = segments.indexOf('companies');
    return i >= 0 ? (firstId(segments.slice(i)) ?? null) : null;
  }
  return user.companyId ?? null;
}
