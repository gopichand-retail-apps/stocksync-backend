import type { Server as HttpServer } from 'node:http';
import type { RequestHandler } from 'express';
import { Server } from 'socket.io';
import { AuthService } from '../auth/auth.service.js';
import { SessionSocketRegistry } from './session-sockets.service.js';
import { StockEventsService, inventoryEventRooms, inventorySubscriptionRooms } from './stock-events.service.js';

export interface LiveUpdatesOptions {
  httpServer: HttpServer;
  allowedOrigins: Set<string>;
  sessionMiddleware: RequestHandler;
  auth: AuthService;
  sockets: SessionSocketRegistry;
  events: StockEventsService;
}

/**
 * Attaches the read-only inventory socket. The user is re-read from the database at the handshake, one room
 * is joined per granted location, and the session's sockets are tracked so revocation can close them.
 */
export function attachLiveUpdates(options: LiveUpdatesOptions): Server {
  const { httpServer, allowedOrigins, sessionMiddleware, auth, sockets, events } = options;
  const socketServer = new Server(httpServer, {
    path: '/socket.io',
    cors: { origin: [...allowedOrigins], credentials: true },
  });
  socketServer.engine.use(sessionMiddleware);
  socketServer.use(async (socket, next) => {
    try {
      const userId = socket.request.session?.userId;
      const user = userId ? await auth.loadActiveUser(userId) : undefined;
      if (!user) return next(new Error('Authentication required'));

      const rooms = inventorySubscriptionRooms(user);
      await Promise.all(
        rooms.map(async (room) => {
          await socket.join(room);
        }),
      );
      sockets.track(socket.request.sessionID, socket, rooms);
      socket.on('disconnect', () => sockets.release(socket.id));
      next();
    } catch {
      next(new Error('Inventory subscription unavailable'));
    }
  });
  events.attachPublisher((event) => {
    socketServer.to(inventoryEventRooms(event.locationId)).emit('inventory.updated', event);
  });
  return socketServer;
}
