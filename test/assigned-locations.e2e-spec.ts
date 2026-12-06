import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import session from 'express-session';
import request from 'supertest';
import { AppModule } from './../src/app.module.js';
import { SESSION_COOKIE_NAME } from './../src/auth/auth.controller.js';
import { ApiExceptionFilter } from './../src/common/api-exception.filter.js';
import { DatabaseService } from './../src/database/database.service.js';

const PASSWORD = 'stock-demo-only';
const CENTRAL = 'loc-central';
const NORTH = 'loc-north';
const HARBOR = 'loc-harbor';

interface Row {
  locationId: string;
  skuId: string;
  onHand: number;
  reserved: number;
  available: number;
  version: number;
}

describe('STK-02 assigned locations and live membership', () => {
  let app: INestApplication;
  let database: DatabaseService;
  let originalDataDirectory: string | undefined;
  let originalNodeEnvironment: string | undefined;

  beforeAll(() => {
    originalDataDirectory = process.env.STOCKSYNC_DATA_DIR;
    originalNodeEnvironment = process.env.NODE_ENV;
    process.env.NODE_ENV = 'test';
    delete process.env.STOCKSYNC_DATA_DIR;
  });

  beforeEach(async () => {
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.use(
      session({
        name: SESSION_COOKIE_NAME,
        secret: 'stocksync-stk02-only-session-secret',
        resave: false,
        saveUninitialized: false,
        cookie: { httpOnly: true, sameSite: 'lax', secure: false },
      }),
    );
    app.useGlobalFilters(new ApiExceptionFilter());
    await app.init();
    database = app.get(DatabaseService);
  });

  afterEach(async () => {
    await app.close();
  });

  afterAll(() => {
    if (originalDataDirectory === undefined) delete process.env.STOCKSYNC_DATA_DIR;
    else process.env.STOCKSYNC_DATA_DIR = originalDataDirectory;
    if (originalNodeEnvironment === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnvironment;
  });

  async function signIn(email: string) {
    const agent = request.agent(app.getHttpServer());
    const login = await agent.post('/api/v1/auth/login').send({ email, password: PASSWORD }).expect(200);
    return { agent, csrf: login.body.csrfToken as string, user: login.body.user };
  }

  const key = () => `stk02-${randomUUID()}`;

  async function rowsFor(agent: ReturnType<typeof request.agent>, query = ''): Promise<Row[]> {
    const { body } = await agent.get(`/api/v1/inventory${query}`).expect(200);
    return body;
  }

  describe('read isolation for a manager granted one location', () => {
    it('lists only the granted location through every collection route', async () => {
      const { agent } = await signIn('manager.north@stocksync.test');

      const locations = await agent.get('/api/v1/locations').expect(200);
      expect(locations.body.map((location: { id: string }) => location.id)).toEqual([NORTH]);

      const rows = await rowsFor(agent);
      expect(rows).toHaveLength(6);
      expect(new Set(rows.map((row) => row.locationId))).toEqual(new Set([NORTH]));

      const overview = await agent.get('/api/v1/overview').expect(200);
      expect(overview.body.metrics.unitsOnHand).toBe(rows.reduce((sum, row) => sum + row.onHand, 0));
      expect(overview.body.activity.every((entry: { locationId: string }) => entry.locationId === NORTH)).toBe(true);

      const ledger = await agent.get('/api/v1/ledger?limit=100').expect(200);
      expect(ledger.body.length).toBeGreaterThan(0);
      expect(ledger.body.every((entry: { locationId: string }) => entry.locationId === NORTH)).toBe(true);
      await agent.get('/api/v1/transfers').expect(200, []);
      await agent.get('/api/v1/reservations').expect(200, []);
    });

    it.each(['inventory', 'overview', 'ledger', 'reservations'])(
      'answers 404 for another location through the %s query parameter',
      async (route) => {
        const { agent } = await signIn('manager.north@stocksync.test');

        const response = await agent.get(`/api/v1/${route}?locationId=${CENTRAL}`).expect(404);
        expect(response.body.code).toBe('LOCATION_NOT_FOUND');
        await agent.get(`/api/v1/${route}?locationId=loc-does-not-exist`).expect(404);
      },
    );

    it('answers a ledger movement at another location exactly like a missing movement', async () => {
      const full = await signIn('manager@stocksync.test');
      const central = await full.agent.get(`/api/v1/ledger?locationId=${CENTRAL}&limit=1`).expect(200);
      const { agent } = await signIn('manager.north@stocksync.test');

      const foreign = await agent.get(`/api/v1/ledger/${central.body[0].id}`).expect(404);
      const missing = await agent.get(`/api/v1/ledger/${randomUUID()}`).expect(404);
      expect({ ...foreign.body, requestId: undefined }).toEqual({ ...missing.body, requestId: undefined });
    });
  });

  describe('write isolation', () => {
    it('answers 404 and changes nothing when a body names another location', async () => {
      const { agent, csrf } = await signIn('manager.north@stocksync.test');
      const full = await signIn('manager@stocksync.test');
      const before = await rowsFor(full.agent, `?locationId=${CENTRAL}`);
      const post = (path: string, body: object) =>
        agent.post(`/api/v1/${path}`).set('X-CSRF-Token', csrf).set('Idempotency-Key', key()).send(body);

      await post('receipts', { locationId: CENTRAL, skuId: 'sku-coffee', quantity: 1 }).expect(404);
      await post('adjustments', { locationId: CENTRAL, skuId: 'sku-coffee', delta: 1, note: 'tamper' }).expect(404);
      await post('reservations', { locationId: CENTRAL, skuId: 'sku-coffee', quantity: 1 }).expect(404);
      await post('cycle-counts', {
        locationId: CENTRAL,
        skuId: 'sku-coffee',
        expectedVersion: 1,
        countedQuantity: 1,
      }).expect(404);
      await post('transfers', {
        fromLocationId: CENTRAL,
        toLocationId: NORTH,
        skuId: 'sku-coffee',
        quantity: 1,
      }).expect(404);

      expect(await rowsFor(full.agent, `?locationId=${CENTRAL}`)).toEqual(before);
    });

    it('answers 404 when releasing a reservation or receiving a transfer that belongs elsewhere', async () => {
      const full = await signIn('manager@stocksync.test');
      const reservation = await full.agent
        .post('/api/v1/reservations')
        .set('X-CSRF-Token', full.csrf)
        .set('Idempotency-Key', key())
        .send({ locationId: CENTRAL, skuId: 'sku-coffee', quantity: 1 })
        .expect(201);
      const transfer = await full.agent
        .post('/api/v1/transfers')
        .set('X-CSRF-Token', full.csrf)
        .set('Idempotency-Key', key())
        .send({ fromLocationId: CENTRAL, toLocationId: HARBOR, skuId: 'sku-coffee', quantity: 1 })
        .expect(201);
      const { agent, csrf } = await signIn('manager.north@stocksync.test');

      await agent
        .patch(`/api/v1/reservations/${reservation.body.id}/release`)
        .set('X-CSRF-Token', csrf)
        .set('Idempotency-Key', key())
        .expect(404);
      await agent
        .patch(`/api/v1/transfers/${transfer.body.id}/receive`)
        .set('X-CSRF-Token', csrf)
        .set('Idempotency-Key', key())
        .expect(404);
      await agent.get('/api/v1/transfers').expect(200, []);
    });

    it('needs a grant at the source to create a transfer and at the destination to receive it', async () => {
      const north = await signIn('manager.north@stocksync.test');
      const full = await signIn('manager@stocksync.test');

      const outbound = await north.agent
        .post('/api/v1/transfers')
        .set('X-CSRF-Token', north.csrf)
        .set('Idempotency-Key', key())
        .send({ fromLocationId: NORTH, toLocationId: CENTRAL, skuId: 'sku-coffee', quantity: 1 })
        .expect(201);
      await north.agent
        .patch(`/api/v1/transfers/${outbound.body.id}/receive`)
        .set('X-CSRF-Token', north.csrf)
        .set('Idempotency-Key', key())
        .expect(404);
      await full.agent
        .patch(`/api/v1/transfers/${outbound.body.id}/receive`)
        .set('X-CSRF-Token', full.csrf)
        .set('Idempotency-Key', key())
        .expect(200);

      const inbound = await full.agent
        .post('/api/v1/transfers')
        .set('X-CSRF-Token', full.csrf)
        .set('Idempotency-Key', key())
        .send({ fromLocationId: CENTRAL, toLocationId: NORTH, skuId: 'sku-tea', quantity: 1 })
        .expect(201);
      await full.agent
        .post('/api/v1/transfers')
        .set('X-CSRF-Token', full.csrf)
        .set('Idempotency-Key', key())
        .send({ fromLocationId: CENTRAL, toLocationId: HARBOR, skuId: 'sku-tea', quantity: 1 })
        .expect(201);
      const visible = await north.agent.get('/api/v1/transfers').expect(200);
      expect(new Set(visible.body.map((entry: { id: string }) => entry.id))).toEqual(
        new Set([inbound.body.id, outbound.body.id]),
      );
      await north.agent
        .patch(`/api/v1/transfers/${inbound.body.id}/receive`)
        .set('X-CSRF-Token', north.csrf)
        .set('Idempotency-Key', key())
        .expect(200);
    });

    it('lets an auditor granted one location read there but never write', async () => {
      const { agent, csrf } = await signIn('auditor.north@stocksync.test');

      expect((await rowsFor(agent)).every((row) => row.locationId === NORTH)).toBe(true);
      await agent.get(`/api/v1/inventory?locationId=${CENTRAL}`).expect(404);
      for (const locationId of [NORTH, CENTRAL]) {
        await agent
          .post('/api/v1/adjustments')
          .set('X-CSRF-Token', csrf)
          .set('Idempotency-Key', key())
          .send({ locationId, skuId: 'sku-coffee', delta: 1, note: 'auditor write' })
          .expect(403)
          .expect(({ body }) => expect(body.code).toBe('ROLE_REQUIRED'));
      }
    });
  });

  describe('membership is re-read on every request', () => {
    it('answers 401 SESSION_REVOKED once a signed-in user is deactivated and clears the session', async () => {
      const { agent } = await signIn('associate@stocksync.test');
      await agent.get('/api/v1/inventory').expect(200);

      await database.query('UPDATE users SET is_active = FALSE WHERE id = $1', ['user-associate']);

      await agent
        .get('/api/v1/inventory')
        .expect(401)
        .expect('X-Error-Code', 'SESSION_REVOKED')
        .expect(({ body }) => expect(body.code).toBe('SESSION_REVOKED'));
      await agent.get('/api/v1/auth/session').expect(200, { user: null, csrfToken: null });
      await agent
        .get('/api/v1/inventory')
        .expect(401)
        .expect(({ body }) => expect(body.code).toBe('AUTH_REQUIRED'));
    });

    it('answers 401 SESSION_REVOKED when the user record no longer exists', async () => {
      const { agent } = await signIn('manager.north@stocksync.test');
      await database.query('DELETE FROM location_grants WHERE user_id = $1', ['user-manager-north']);
      await database.query('DELETE FROM users WHERE id = $1', ['user-manager-north']);

      await agent
        .get('/api/v1/inventory')
        .expect(401)
        .expect(({ body }) => expect(body.code).toBe('SESSION_REVOKED'));
    });

    it('applies a downgrade to the next request without a new sign-in', async () => {
      const { agent, csrf } = await signIn('manager.north@stocksync.test');
      const adjust = () =>
        agent
          .post('/api/v1/adjustments')
          .set('X-CSRF-Token', csrf)
          .set('Idempotency-Key', key())
          .send({ locationId: NORTH, skuId: 'sku-coffee', delta: 1, note: 'before downgrade' });
      await adjust().expect(201);

      await database.query(`UPDATE users SET role = 'auditor' WHERE id = $1`, ['user-manager-north']);

      await adjust()
        .expect(403)
        .expect(({ body }) => expect(body.code).toBe('ROLE_REQUIRED'));
      await agent.get('/api/v1/inventory').expect(200);
      const current = await agent.get('/api/v1/auth/session').expect(200);
      expect(current.body.user.role).toBe('auditor');
    });

    it('drops a revoked grant on the next request', async () => {
      const { agent } = await signIn('manager.north@stocksync.test');
      await rowsFor(agent);

      await database.query('DELETE FROM location_grants WHERE user_id = $1 AND location_id = $2', [
        'user-manager-north',
        NORTH,
      ]);

      await agent.get(`/api/v1/inventory?locationId=${NORTH}`).expect(404);
      expect(await rowsFor(agent)).toEqual([]);
      await agent.get('/api/v1/locations').expect(200, []);
    });

    it('picks up a newly granted location on the next request', async () => {
      const { agent } = await signIn('auditor.north@stocksync.test');
      await agent.get(`/api/v1/inventory?locationId=${HARBOR}`).expect(404);

      await database.query('INSERT INTO location_grants (user_id, location_id) VALUES ($1, $2)', [
        'user-auditor-north',
        HARBOR,
      ]);

      const rows = await rowsFor(agent, `?locationId=${HARBOR}`);
      expect(rows).toHaveLength(6);
    });
  });

  describe('existing users keep what they could see', () => {
    it('keeps every seeded manager and auditor row and confines the associate to home', async () => {
      for (const email of ['manager@stocksync.test', 'auditor@stocksync.test']) {
        const { agent } = await signIn(email);
        expect(await rowsFor(agent)).toHaveLength(18);
        const locations = await agent.get('/api/v1/locations').expect(200);
        expect(locations.body.map((location: { id: string }) => location.id).sort()).toEqual([CENTRAL, HARBOR, NORTH]);
      }

      const associate = await signIn('associate@stocksync.test');
      const rows = await rowsFor(associate.agent);
      expect(rows).toHaveLength(6);
      expect(new Set(rows.map((row) => row.locationId))).toEqual(new Set([CENTRAL]));
      await associate.agent.get(`/api/v1/inventory?locationId=${NORTH}`).expect(404);
      await associate.agent
        .post('/api/v1/receipts')
        .set('X-CSRF-Token', associate.csrf)
        .set('Idempotency-Key', key())
        .send({ locationId: NORTH, skuId: 'sku-coffee', quantity: 1 })
        .expect(404);
      await associate.agent
        .post('/api/v1/receipts')
        .set('X-CSRF-Token', associate.csrf)
        .set('Idempotency-Key', key())
        .send({ locationId: CENTRAL, skuId: 'sku-coffee', quantity: 1 })
        .expect(201);
    });

    it('does not reveal a user grant list in the public user payload', async () => {
      const { user } = await signIn('manager.north@stocksync.test');

      expect(Object.keys(user).sort()).toEqual(['displayName', 'email', 'homeLocationId', 'id', 'role']);
      expect(user.homeLocationId).toBe(NORTH);
    });
  });

  describe('shared stock record', () => {
    it('shows a granted reader available = on hand - reserved and an ungranted reader no row at all', async () => {
      await database.query(
        `UPDATE inventory SET on_hand = 7, reserved = 2 WHERE location_id = $1 AND sku_id = 'sku-coffee'`,
        [NORTH],
      );
      const granted = await signIn('auditor.north@stocksync.test');
      const ungranted = await signIn('associate@stocksync.test');

      const row = (await rowsFor(granted.agent)).find((entry) => entry.skuId === 'sku-coffee');
      expect(row).toMatchObject({ locationId: NORTH, onHand: 7, reserved: 2, available: 5 });

      expect(await rowsFor(ungranted.agent)).not.toContainEqual(expect.objectContaining({ locationId: NORTH }));
      await ungranted.agent.get(`/api/v1/inventory?locationId=${NORTH}`).expect(404);
      const overview = await ungranted.agent.get('/api/v1/overview').expect(200);
      expect(JSON.stringify(overview.body)).not.toContain(NORTH);
    });
  });
});
