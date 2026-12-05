import { JwtService } from '@nestjs/jwt';
import { WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { Server } from 'socket.io';
import {
  CORS_SOCKETS,
  RUTA_SOCKET_IO,
  TenantGateway,
} from 'src/common/tenant/tenant.gateway';
import { DataSource } from 'typeorm';

/**
 * Empuja incidentes en vivo al tablero del backoffice.
 * El front se suscribe al namespace /incidents con su token.
 */
@WebSocketGateway({
  path: RUTA_SOCKET_IO,
  namespace: '/incidents',
  cors: CORS_SOCKETS,
})
export class IncidentsGateway extends TenantGateway {
  @WebSocketServer()
  protected readonly server: Server;

  constructor(jwtService: JwtService, dataSource: DataSource) {
    super(jwtService, dataSource);
  }

  emitNew(incident: { companyId?: string }) {
    this.emitirAEmpresa(incident?.companyId, 'incident:new', incident);
  }

  emitUpdate(incident: { companyId?: string }) {
    this.emitirAEmpresa(incident?.companyId, 'incident:update', incident);
  }
}
