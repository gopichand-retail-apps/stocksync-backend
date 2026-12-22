import { Inject, Injectable, Optional } from '@nestjs/common';

/** The few socket.io Socket members the registry needs; a fake satisfies it in unit tests. */
export interface LiveSocket {
  id: string;
  join(room: string): unknown;
  leave(room: string): unknown;
  disconnect(close?: boolean): unknown;
}

export interface SocketLimits {
  perSession: number;
  total: number;
}

export const SOCKET_LIMITS = Symbol('STOCKSYNC_SOCKET_LIMITS');
export const DEFAULT_SOCKET_LIMITS: SocketLimits = { perSession: 5, total: 200 };

interface TrackedSocket {
  socket: LiveSocket;
  sessionId: string;
  rooms: Set<string>;
}

/** Tracks live sockets by session so revocation, logout and grant changes can reach them. */
@Injectable()
export class SessionSocketRegistry {
  private readonly bySocketId = new Map<string, TrackedSocket>();
  private readonly limits: SocketLimits;

  constructor(@Optional() @Inject(SOCKET_LIMITS) limits?: SocketLimits) {
    this.limits = limits ?? DEFAULT_SOCKET_LIMITS;
  }

  /** Admits a socket unless its session or the whole server is at its cap; a refused socket is not tracked. */
  track(sessionId: string, socket: LiveSocket, rooms: string[]): boolean {
    this.bySocketId.delete(socket.id);
    if (this.bySocketId.size >= this.limits.total) return false;
    if (this.socketsOf(sessionId).length >= this.limits.perSession) return false;
    this.bySocketId.set(socket.id, { socket, sessionId, rooms: new Set(rooms) });
    return true;
  }

  count(): number {
    return this.bySocketId.size;
  }

  release(socketId: string): void {
    this.bySocketId.delete(socketId);
  }

  /** Disconnects every socket of the session and returns how many were open. */
  disconnectSession(sessionId: string): number {
    const sockets = this.socketsOf(sessionId);
    for (const tracked of sockets) {
      this.bySocketId.delete(tracked.socket.id);
      tracked.socket.disconnect(true);
    }
    return sockets.length;
  }

  /** Joins newly granted rooms and leaves revoked ones for every socket of the session. */
  async syncSession(sessionId: string, rooms: string[]): Promise<void> {
    const wanted = new Set(rooms);
    for (const tracked of this.socketsOf(sessionId)) {
      for (const room of tracked.rooms) {
        if (wanted.has(room)) continue;
        await tracked.socket.leave(room);
        tracked.rooms.delete(room);
      }
      for (const room of wanted) {
        if (tracked.rooms.has(room)) continue;
        await tracked.socket.join(room);
        tracked.rooms.add(room);
      }
    }
  }

  private socketsOf(sessionId: string): TrackedSocket[] {
    return [...this.bySocketId.values()].filter((tracked) => tracked.sessionId === sessionId);
  }
}
