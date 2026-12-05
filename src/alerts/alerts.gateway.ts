import { JwtService } from '@nestjs/jwt';
import { WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { Server } from 'socket.io';
import {
  CORS_SOCKETS,
  RUTA_SOCKET_IO,
  TenantGateway,
} from 'src/common/tenant/tenant.gateway';
import { DataSource } from 'typeorm';

@WebSocketGateway({
  path: RUTA_SOCKET_IO,
  namespace: '/alerts',
  cors: CORS_SOCKETS,
})
export class AlertsGateway extends TenantGateway {
  @WebSocketServer()
  protected readonly server: Server;

  constructor(jwtService: JwtService, dataSource: DataSource) {
    super(jwtService, dataSource);
  }

  emitNew(alert: { companyId?: string }) {
    this.emitirAEmpresa(alert?.companyId, 'alert:new', alert);
  }

  emitUpdate(alert: { companyId?: string }) {
    this.emitirAEmpresa(alert?.companyId, 'alert:update', alert);
  }
}
