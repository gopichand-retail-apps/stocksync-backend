import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseService } from './database.service.js';
import { initialSchema } from './migrations/001_initial_schema.js';
import { locationGrantsMigration } from './migrations/002_location_grants.js';

async function grantsOf(database: { query: DatabaseService['query'] }): Promise<Record<string, string[]>> {
  const result = await database.query<{ user_id: string; location_id: string }>(
    'SELECT user_id, location_id FROM location_grants ORDER BY user_id, location_id',
  );
  const grants: Record<string, string[]> = {};
  for (const row of result.rows) (grants[row.user_id] ??= []).push(row.location_id);
  return grants;
}

describe('migration 002 location grants', () => {
  let legacy: PGlite;

  beforeEach(async () => {
    legacy = new PGlite();
    await legacy.exec(initialSchema);
    for (const id of ['loc-a', 'loc-b', 'loc-c']) {
      await legacy.query('INSERT INTO locations (id, code, name, region) VALUES ($1, $2, $2, $2)', [id, id]);
    }
    const users = [
      ['u-assoc', 'associate', 'loc-b'],
      ['u-manager', 'inventory_manager', 'loc-a'],
      ['u-auditor', 'auditor', 'loc-c'],
    ];
    for (const [id, role, home] of users) {
      await legacy.query(
        `INSERT INTO users (id, email, display_name, role, password_hash, home_location_id)
         VALUES ($1, $1 || '@example.test', $1, $2, 'x', $3)`,
        [id, role, home],
      );
    }
  });

  afterEach(async () => {
    await legacy.close();
  });

  it('backfills associates to their home location and managers and auditors to every location', async () => {
    await legacy.exec(locationGrantsMigration);

    expect(await grantsOf(legacy)).toEqual({
      'u-assoc': ['loc-b'],
      'u-auditor': ['loc-a', 'loc-b', 'loc-c'],
      'u-manager': ['loc-a', 'loc-b', 'loc-c'],
    });
  });

  it('can be applied twice without duplicating or failing', async () => {
    await legacy.exec(locationGrantsMigration);
    await legacy.exec(locationGrantsMigration);

    expect(Object.values(await grantsOf(legacy)).flat()).toHaveLength(7);
  });

  it('rejects a grant for an unknown user or location and a duplicate pair', async () => {
    await legacy.exec(locationGrantsMigration);

    await expect(legacy.query(`INSERT INTO location_grants VALUES ('nobody', 'loc-a')`)).rejects.toThrow();
    await expect(legacy.query(`INSERT INTO location_grants VALUES ('u-assoc', 'loc-zzz')`)).rejects.toThrow();
    await expect(legacy.query(`INSERT INTO location_grants VALUES ('u-assoc', 'loc-b')`)).rejects.toThrow();
  });
});

describe('DatabaseService migration and seed', () => {
  let database: DatabaseService;

  beforeEach(async () => {
    process.env.STOCKSYNC_DATA_DIR = 'memory://';
    database = new DatabaseService();
    await database.onModuleInit();
  });

  afterEach(async () => {
    await database.onModuleDestroy();
    delete process.env.STOCKSYNC_DATA_DIR;
  });

  it('records both migrations and seeds grants for the demo users and the single-location isolation pair', async () => {
    const versions = await database.query<{ version: string }>(
      'SELECT version FROM schema_migrations ORDER BY version',
    );
    expect(versions.rows.map((row) => row.version)).toEqual(['001_initial_schema', '002_location_grants']);

    expect(await grantsOf(database)).toEqual({
      'user-associate': ['loc-central'],
      'user-manager': ['loc-central', 'loc-harbor', 'loc-north'],
      'user-auditor': ['loc-central', 'loc-harbor', 'loc-north'],
      'user-manager-north': ['loc-north'],
      'user-auditor-north': ['loc-north'],
    });
    const isolation = await database.query<{ email: string; role: string; home_location_id: string }>(
      `SELECT email, role, home_location_id FROM users WHERE id IN ('user-manager-north', 'user-auditor-north')
       ORDER BY id`,
    );
    expect(isolation.rows).toEqual([
      { email: 'auditor.north@stocksync.test', role: 'auditor', home_location_id: 'loc-north' },
      { email: 'manager.north@stocksync.test', role: 'inventory_manager', home_location_id: 'loc-north' },
    ]);
  });

  it('keeps migrations and grants stable when initialization is repeated', async () => {
    const before = await grantsOf(database);

    await database.onModuleInit();

    expect(await grantsOf(database)).toEqual(before);
    const count = await database.query<{ count: number }>('SELECT COUNT(*)::integer AS count FROM schema_migrations');
    expect(count.rows[0]?.count).toBe(2);
  });

  it('lists the grants of an active user and nothing for an inactive or unknown one', async () => {
    await database.query('UPDATE users SET is_active = FALSE WHERE id = $1', ['user-auditor']);
    const { AuthService } = await import('../auth/auth.service.js');
    const auth = new AuthService(database);

    await expect(auth.loadActiveUser('user-manager-north')).resolves.toMatchObject({
      id: 'user-manager-north',
      role: 'inventory_manager',
      homeLocationId: 'loc-north',
      locationIds: ['loc-north'],
    });
    await expect(auth.loadActiveUser('user-auditor')).resolves.toBeUndefined();
    await expect(auth.loadActiveUser('user-unknown')).resolves.toBeUndefined();
  });
});
