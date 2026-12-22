import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { RequestHandler } from 'express';
import { Server } from 'socket.io';
import { AuthService } from '../auth/auth.service.js';
import { createHostGuard, createUpgradeGuard } from './host-allowlist.js';
import { SessionSocketRegistry } from './session-sockets.service.js';
import { StockEventsService, inventoryEventRooms, inventorySubscriptionRooms } from './stock-events.service.js';

/** Browsers always send Origin on a WebSocket upgrade; same-origin polling GETs may omit it. */
function isAllowedOrigin(request: IncomingMessage, allowedOrigins: Set<string>): boolean {
  const origin = request.headers.origin;
  return origin === undefined || allowedOrigins.has(origin);
}

export interface LiveUpdatesOptions {
  httpServer: HttpServer;
  allowedOrigins: Set<string>;
  sessionMiddleware: RequestHandler;
  auth: AuthService;
  sockets: SessionSocketRegistry;
  events: StockEventsService;
  /** Extra hostnames besides loopback; handshakes and upgrades with any other Host are refused with 421. */
  allowedHosts?: ReadonlySet<string>;
  /** How long a connection may stay open without joining the namespace. */
  connectTimeoutMs?: number;
}

export const MAX_CLIENT_MESSAGE_BYTES = 16 * 1024;
export const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;

/**
 * Attaches the read-only inventory socket. The handshake must come from an allowed Origin (CORS does not
 * apply to WebSocket upgrades), the user is re-read from the database, one room is joined per granted
 * location, and sockets are tracked per session so revocation can close them and caps can bound them.
 * Clients only receive, so incoming messages are bounded to 16 KB.
 */
export function attachLiveUpdates(options: LiveUpdatesOptions): Server {
  const { httpServer, allowedOrigins, sessionMiddleware, auth, sockets, events } = options;
  const allowedHosts = options.allowedHosts ?? new Set<string>();
  httpServer.prependListener('upgrade', createUpgradeGuard(allowedHosts));
  const socketServer = new Server(httpServer, {
    path: '/socket.io',
    cors: { origin: [...allowedOrigins], credentials: true },
    allowRequest: (request, callback) => callback(null, isAllowedOrigin(request, allowedOrigins)),
    maxHttpBufferSize: MAX_CLIENT_MESSAGE_BYTES,
    connectTimeout: options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
  });
  socketServer.engine.use(createHostGuard(allowedHosts));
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
      // A client that left during the checks above already fired its close event; do not hold a slot for it.
      if (socket.conn.readyState !== 'open') return next(new Error('Connection closed'));
      if (!sockets.track(socket.request.sessionID, socket, rooms)) {
        return next(new Error('Too many connections'));
      }
      // The engine connection also closes when a client leaves before this handshake finishes.
      socket.conn.once('close', () => sockets.release(socket.id));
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
