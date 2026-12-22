import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { StockEventsService } from './../src/common/stock-events.service.js';
import { DatabaseService } from './../src/database/database.service.js';
import { WEB_ORIGIN, startLiveApp, type LiveApp } from './support/live-app.js';

const event = (locationId: string) => ({ locationId, skuId: 'sku-coffee', version: 2, eventType: 'receipt' as const });

describe('STK-02 live-update membership', () => {
  let live: LiveApp;

  beforeEach(async () => {
    live = await startLiveApp();
  });

  afterEach(async () => {
    await live.stop();
  });

  async function connect(email: string) {
    const { cookie, csrf } = await live.signIn(email);
    const client = live.client(cookie);
    await client.open();
    const answer = await client.connectNamespace();
    return { cookie, csrf, client, answer };
  }

  const publish = (...locations: string[]) => {
    const events = live.app.get(StockEventsService);
    for (const locationId of locations) events.publish(event(locationId));
  };

  it('delivers only granted locations to a scoped manager', async () => {
    const { client, answer } = await connect('manager.north@stocksync.test');
    expect(answer.startsWith('40')).toBe(true);

    publish('loc-central', 'loc-north', 'loc-harbor');
    const packets = (await client.poll()).join('|');

    expect(packets).toContain('"locationId":"loc-north"');
    expect(packets).not.toContain('loc-central');
    expect(packets).not.toContain('loc-harbor');
  });

  it('delivers every seeded location to a manager granted all of them', async () => {
    const { client } = await connect('manager@stocksync.test');

    publish('loc-central', 'loc-north', 'loc-harbor');
    const packets = (await client.poll()).join('|');

    for (const location of ['loc-central', 'loc-north', 'loc-harbor']) expect(packets).toContain(location);
  });

  it('refuses a handshake for a user who was deactivated after signing in', async () => {
    const { cookie } = await live.signIn('associate@stocksync.test');
    await live.app.get(DatabaseService).query('UPDATE users SET is_active = FALSE WHERE id = $1', ['user-associate']);
    const client = live.client(cookie);
    await client.open();

    expect((await client.connectNamespace()).startsWith('44')).toBe(true);
  });

  it('disconnects the sockets of a session on the request that finds the user deactivated', async () => {
    const { cookie, client } = await connect('associate@stocksync.test');
    await live.app.get(DatabaseService).query('UPDATE users SET is_active = FALSE WHERE id = $1', ['user-associate']);

    await request(live.app.getHttpServer())
      .get('/api/v1/inventory')
      .set('Cookie', cookie)
      .expect(401)
      .expect(({ body }) => expect(body.code).toBe('SESSION_REVOKED'));

    expect(await client.poll()).toContain('41');
  });

  it('disconnects the sockets of a session on logout', async () => {
    const { cookie, csrf, client } = await connect('manager@stocksync.test');

    await request(live.app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Cookie', cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', csrf)
      .expect(200);

    expect(await client.poll()).toContain('41');
  });

  it('moves rooms to the current grants on the next request without a reconnect', async () => {
    const { cookie, client } = await connect('manager.north@stocksync.test');
    const database = live.app.get(DatabaseService);
    await database.query('DELETE FROM location_grants WHERE user_id = $1 AND location_id = $2', [
      'user-manager-north',
      'loc-north',
    ]);
    await database.query('INSERT INTO location_grants (user_id, location_id) VALUES ($1, $2)', [
      'user-manager-north',
      'loc-harbor',
    ]);

    await request(live.app.getHttpServer()).get('/api/v1/inventory').set('Cookie', cookie).expect(200);
    publish('loc-north', 'loc-harbor');
    const packets = (await client.poll()).join('|');

    expect(packets).toContain('"locationId":"loc-harbor"');
    expect(packets).not.toContain('loc-north');
  });
});
