import type { INestApplication } from '@nestjs/common';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { bootstrap } from '../../src/main.js';
import { PollingClient } from './engine-polling-client.js';

export const WEB_ORIGIN = 'http://127.0.0.1:5401';

export interface LiveApp {
  app: INestApplication;
  port: number;
  signIn(email: string): Promise<{ cookie: string; csrf: string }>;
  client(cookie: string, headers?: Record<string, string>): PollingClient;
  stop(): Promise<void>;
}

const ENV_KEYS = ['NODE_ENV', 'STOCKSYNC_DATA_DIR', 'WEB_ORIGIN', 'SESSION_SECRET', 'STOCKSYNC_ALLOWED_HOSTS'] as const;

/** Boots the real server (main.ts) on an ephemeral loopback port with an isolated in-memory database. */
export async function startLiveApp(
  environment: Partial<Record<(typeof ENV_KEYS)[number], string>> = {},
): Promise<LiveApp> {
  const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  process.env.NODE_ENV = 'test';
  process.env.STOCKSYNC_DATA_DIR = 'memory://';
  process.env.WEB_ORIGIN = WEB_ORIGIN;
  delete process.env.SESSION_SECRET;
  delete process.env.STOCKSYNC_ALLOWED_HOSTS;
  Object.assign(process.env, environment);

  const restore = () => {
    for (const key of ENV_KEYS) {
      const value = saved[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  let app: INestApplication;
  try {
    app = await bootstrap(0);
  } catch (error) {
    restore();
    throw error;
  }
  const port = (app.getHttpServer().address() as AddressInfo).port;
  const clients = new Set<PollingClient>();

  return {
    app,
    port,
    async signIn(email) {
      const response = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('Origin', WEB_ORIGIN)
        .send({ email, password: 'stock-demo-only' })
        .expect(200);
      const cookie = (response.headers['set-cookie'] as unknown as string[])
        .map((entry) => entry.split(';')[0])
        .join('; ');
      return { cookie, csrf: response.body.csrfToken as string };
    },
    client(cookie, headers = {}) {
      const client = new PollingClient({ port, headers: { cookie, origin: WEB_ORIGIN, ...headers } });
      clients.add(client);
      return client;
    },
    async stop() {
      try {
        await Promise.all([...clients].map((client) => client.close()));
      } finally {
        try {
          await app.close();
        } finally {
          restore();
        }
      }
    },
  };
}
