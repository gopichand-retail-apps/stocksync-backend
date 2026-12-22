import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { RequestHandler } from 'express';
import type { Server as SocketServer } from 'socket.io';
import { afterEach, describe, expect, it } from 'vitest';
import type { AuthService } from './../src/auth/auth.service.js';
import type { SessionUser } from './../src/auth/auth.types.js';
import { attachLiveUpdates } from './../src/common/live-updates.js';
import { SessionSocketRegistry } from './../src/common/session-sockets.service.js';
import { StockEventsService } from './../src/common/stock-events.service.js';
import { PollingClient } from './support/engine-polling-client.js';

const ORIGIN = 'http://127.0.0.1:5401';
const user: SessionUser = {
  id: 'user-1',
  email: 'user@stocksync.test',
  displayName: 'User',
  role: 'inventory_manager',
  homeLocationId: 'loc-a',
  locationIds: ['loc-a'],
};

interface Harness {
  port: number;
  registry: SessionSocketRegistry;
  events: StockEventsService;
  io: SocketServer;
  client(sessionId: string, headers?: Record<string, string>): PollingClient;
  stop(): Promise<void>;
}

/** The real live-updates wiring on a bare loopback server; the cookie value stands in for the session id. */
async function startHarness(
  options: {
    loadActiveUser?: AuthService['loadActiveUser'];
    registry?: SessionSocketRegistry;
    connectTimeoutMs?: number;
  } = {},
): Promise<Harness> {
  const httpServer: HttpServer = createServer();
  const sessionMiddleware: RequestHandler = (request, _response, next) => {
    const sessionId = /sid=([^;]+)/.exec(request.headers.cookie ?? '')?.[1];
    if (sessionId) {
      request.sessionID = sessionId;
      Object.assign(request, { session: { userId: user.id } });
    }
    next();
  };
  const registry = options.registry ?? new SessionSocketRegistry();
  const events = new StockEventsService();
  const io = attachLiveUpdates({
    httpServer,
    allowedOrigins: new Set([ORIGIN, 'http://localhost:5401']),
    sessionMiddleware,
    auth: { loadActiveUser: options.loadActiveUser ?? (async () => user) } as unknown as AuthService,
    sockets: registry,
    events,
    ...(options.connectTimeoutMs ? { connectTimeoutMs: options.connectTimeoutMs } : {}),
  });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const port = (httpServer.address() as AddressInfo).port;
  return {
    port,
    registry,
    events,
    io,
    client: (sessionId, headers = {}) =>
      new PollingClient({ port, headers: { cookie: `sid=${sessionId}`, origin: ORIGIN, ...headers } }),
    stop: async () => {
      await io.close();
    },
  };
}

describe('STK-R1 live-update socket hardening', () => {
  let harness: Harness | undefined;

  afterEach(async () => {
    await harness?.stop();
    harness = undefined;
  });

  async function connected(sessionId: string): Promise<{ client: PollingClient; answer: string }> {
    if (!harness) throw new Error('harness not started');
    const client = harness.client(sessionId);
    await client.open();
    return { client, answer: await client.connectNamespace() };
  }

  it('refuses a handshake from a foreign Origin and accepts the allowed origins', async () => {
    harness = await startHarness();

    const foreign = await harness.client('s1', { origin: 'http://evil.example' }).open();
    expect(foreign.status).toBe(403);
    const lookalike = await harness.client('s1', { origin: `${ORIGIN}.evil.example` }).open();
    expect(lookalike.status).toBe(403);
    const insecure = await harness.client('s1', { origin: 'https://127.0.0.1:5401' }).open();
    expect(insecure.status).toBe(403);

    for (const origin of [ORIGIN, 'http://localhost:5401']) {
      const allowed = await harness.client('s1', { origin }).open();
      expect(allowed.status).toBe(200);
    }
  });

  it('refuses the sixth socket of one session and keeps the other sessions unaffected', async () => {
    harness = await startHarness();
    for (let index = 0; index < 5; index += 1) {
      expect((await connected('same-session')).answer.startsWith('40')).toBe(true);
    }

    const sixth = await connected('same-session');
    expect(sixth.answer.startsWith('44')).toBe(true);
    expect(sixth.answer).toContain('Too many connections');
    expect((await connected('another-session')).answer.startsWith('40')).toBe(true);
  });

  it('releases a slot when its socket disconnects', async () => {
    harness = await startHarness();
    const sockets = [];
    for (let index = 0; index < 5; index += 1) sockets.push(await connected('same-session'));
    expect((await connected('same-session')).answer.startsWith('44')).toBe(true);

    await sockets[0]?.client.close();

    expect((await connected('same-session')).answer.startsWith('40')).toBe(true);
    expect(harness.registry.count()).toBe(5);
  });

  it('releases the slot of a client that leaves while its handshake is still being checked', async () => {
    let release: (value: SessionUser) => void = () => undefined;
    const gate = new Promise<SessionUser>((resolve) => (release = resolve));
    harness = await startHarness({ loadActiveUser: () => gate });
    const client = harness.client('slow-session');
    await client.open();
    await client.postRaw('40');
    await client.close();

    release(user);
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(harness.registry.count()).toBe(0);
  });

  it('refuses a handshake when the total socket cap is reached and frees it afterwards', async () => {
    harness = await startHarness({ registry: new SessionSocketRegistry({ perSession: 5, total: 2 }) });
    const first = await connected('session-a');
    await connected('session-b');

    expect((await connected('session-c')).answer.startsWith('44')).toBe(true);
    await first.client.close();
    expect((await connected('session-c')).answer.startsWith('40')).toBe(true);
  });

  it('does not hold a slot for a handshake that fails authentication', async () => {
    harness = await startHarness({ loadActiveUser: async () => undefined });

    expect((await connected('revoked')).answer.startsWith('44')).toBe(true);

    expect(harness.registry.count()).toBe(0);
  });

  it('bounds the size of a client message to 16 KB', async () => {
    harness = await startHarness();
    const { client } = await connected('size-session');

    const oversized = await client.postRaw(`42${'x'.repeat(20 * 1024)}`);

    expect(oversized.status).toBe(413);
  });

  it('closes a connection that never joins the namespace within the connect timeout', async () => {
    harness = await startHarness({ connectTimeoutMs: 150 });
    const client = harness.client('idle-session');
    await client.open();

    await new Promise((resolve) => setTimeout(resolve, 600));

    expect(await client.poll()).toContain('1');
    expect(harness.registry.count()).toBe(0);
  });
});
