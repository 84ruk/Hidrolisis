import { WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { Server } from 'socket.io';

@WebSocketGateway({ cors: { origin: ['http://localhost:3000', 'http://127.0.0.1:3000'] } })
export class ReactorGateway {
  @WebSocketServer()
  private server!: Server;

  emitTelemetry(reading: unknown): void {
    this.server.emit('telemetry', reading);
  }

  emitAlarm(alarm: unknown): void {
    this.server.emit('alarm', alarm);
  }
}
