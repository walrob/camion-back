import { Controller, Get, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Readable } from 'stream';
import { Auth } from 'src/auth/decorators/auth.decorator';
import { ActiveUser } from 'src/common/decorators/active-user.decorator';
import { Role } from 'src/common/enums/role.enum';
import { ActiveUserInterface } from 'src/common/interfaces/active-user.interface';
import { DataExportService } from './data-export.service';

/**
 * "Mis datos" (auditoría 3.4): descarga completa de la empresa en dos ZIP.
 * GET a propósito: con la cuenta bloqueada (sólo lectura) se sigue pudiendo
 * descargar, y el AccountStatusGuard la deja pasar también dada de baja. Sin
 * `@Feature`: no depende del plan. El audit log registra cada descarga como
 * EXPORT y se avisa por mail a los administradores.
 */
@ApiTags('Mis datos')
@ApiBearerAuth()
@Controller('data-export')
@Throttle({ medium: { ttl: 10 * 60_000, limit: 6 } })
export class DataExportController {
  constructor(private readonly dataExport: DataExportService) {}

  /** Planillas (Excel y CSV) de cada tabla y el PDF de liquidaciones y órdenes de taller. */
  @Get('datos')
  @Auth(Role.ADMIN)
  async data(@ActiveUser() user: ActiveUserInterface, @Res({ passthrough: true }) res: Response) {
    const name = await this.dataExport.fileBaseName(user);
    void this.dataExport.avisarDescarga(user);
    return zipResponse(res, this.dataExport.dataZip(user), `${name}-datos.zip`);
  }

  /** Archivos originales: documentos, RRHH, adjuntos y firmas. */
  @Get('archivos')
  @Auth(Role.ADMIN)
  async files(@ActiveUser() user: ActiveUserInterface, @Res({ passthrough: true }) res: Response) {
    const name = await this.dataExport.fileBaseName(user);
    return zipResponse(res, await this.dataExport.filesZip(user), `${name}-archivos.zip`);
  }
}

function zipResponse(res: Response, stream: Readable, fileName: string) {
  res.set({
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="${fileName}"`,
    'Cache-Control': 'no-store',
  });
  return new StreamableFile(stream);
}
