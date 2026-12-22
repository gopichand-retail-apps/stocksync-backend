import { request as httpRequest } from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootstrap } from './../src/main.js';
import { startLiveApp, type LiveApp } from './support/live-app.js';

describe('STK-R3 Host header allowlist', () => {
  let live: LiveApp;

  beforeAll(async () => {
    live = await startLiveApp();
  });

  afterAll(async () => {
    await live.stop();
  });

  const refused = (body: unknown, headers: Record<string, unknown>) => {
    expect(body).toEqual({ code: 'HOST_NOT_ALLOWED' });
    expect(headers['cache-control']).toBe('no-store');
    expect(headers['x-error-code']).toBe('HOST_NOT_ALLOWED');
  };

  it('answers 421 for a foreign Host on health, an API route and before the session is read', async () => {
    const server = live.app.getHttpServer();

    for (const path of ['/api/v1/health', '/api/v1/inventory', '/api/v1/auth/session']) {
      const response = await request(server).get(path).set('Host', 'evil.example').expect(421);
      refused(response.body, response.headers);
    }
    const post = await request(server)
      .post('/api/v1/auth/login')
      .set('Host', 'evil.example:5402')
      .set('Origin', 'http://127.0.0.1:5401')
      .send({ email: 'manager@stocksync.test', password: 'stock-demo-only' })
      .expect(421);
    refused(post.body, post.headers);
    expect(post.headers['set-cookie']).toBeUndefined();
  });

  it('answers 421 for a foreign Host on the socket handshake and on a WebSocket upgrade', async () => {
    const { cookie } = await live.signIn('manager@stocksync.test');

    const polling = await live.client(cookie, { host: 'evil.example' }).open();
    expect(polling.status).toBe(421);
    expect(JSON.parse(polling.body)).toEqual({ code: 'HOST_NOT_ALLOWED' });

    const upgrade = await new Promise<number>((resolve, reject) => {
      const outgoing = httpRequest({
        host: '127.0.0.1',
        port: live.port,
        path: '/socket.io/?EIO=4&transport=websocket',
        headers: {
          host: 'evil.example',
          origin: 'http://127.0.0.1:5401',
          cookie,
          connection: 'Upgrade',
          upgrade: 'websocket',
          'sec-websocket-version': '13',
          'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
        },
      });
      outgoing.on('response', (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      });
      outgoing.on('upgrade', (_response, socket) => {
        socket.on('error', () => undefined);
        socket.destroy();
        resolve(101);
      });
      outgoing.on('error', reject);
      outgoing.end();
    });
    expect(upgrade).toBe(421);
  });

  it('serves loopback hosts on any port', async () => {
    const server = live.app.getHttpServer();

    for (const host of ['127.0.0.1:5402', 'localhost:9', '[::1]:5402', 'localhost']) {
      await request(server).get('/api/v1/health').set('Host', host).expect(200);
    }
    const { cookie } = await live.signIn('manager@stocksync.test');
    const client = live.client(cookie, { host: 'localhost:5402' });
    expect((await client.open()).status).toBe(200);
  });

  it.each(['*', 'stocksync.local,*', 'http://stocksync.local', 'stocksync.local:5402'])(
    'refuses to start with STOCKSYNC_ALLOWED_HOSTS=%j',
    async (value) => {
      await expect(startLiveApp({ STOCKSYNC_ALLOWED_HOSTS: value })).rejects.toThrow('STOCKSYNC_ALLOWED_HOSTS');
    },
  );

  it('validates the list before building the application', async () => {
    const saved = process.env.STOCKSYNC_ALLOWED_HOSTS;
    process.env.STOCKSYNC_ALLOWED_HOSTS = '*';
    try {
      await expect(bootstrap(0)).rejects.toThrow('STOCKSYNC_ALLOWED_HOSTS');
    } finally {
      if (saved === undefined) delete process.env.STOCKSYNC_ALLOWED_HOSTS;
      else process.env.STOCKSYNC_ALLOWED_HOSTS = saved;
    }
  });
});

describe('STK-R3 STOCKSYNC_ALLOWED_HOSTS', () => {
  let live: LiveApp;

  beforeAll(async () => {
    live = await startLiveApp({ STOCKSYNC_ALLOWED_HOSTS: 'stocksync.local, api.example.test' });
  });

  afterAll(async () => {
    await live.stop();
  });

  it('serves hostnames listed in the variable and still refuses others', async () => {
    const server = live.app.getHttpServer();

    await request(server).get('/api/v1/health').set('Host', 'stocksync.local:8443').expect(200);
    await request(server).get('/api/v1/health').set('Host', 'API.example.test').expect(200);
    await request(server).get('/api/v1/health').set('Host', 'evil.example').expect(421);
    const { cookie } = await live.signIn('manager@stocksync.test');
    expect((await live.client(cookie, { host: 'stocksync.local' }).open()).status).toBe(200);
  });
});
