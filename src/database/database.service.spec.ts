import { verify } from '@node-rs/argon2';
import { DatabaseService } from './database.service.js';

describe('DatabaseService', () => {
  const password = 'stocksync-test-password';
  let database: DatabaseService;

  beforeAll(async () => {
    vi.stubEnv('NODE_ENV', undefined);
    vi.stubEnv('STOCKSYNC_DATA_DIR', 'memory://');
    vi.stubEnv('STOCKSYNC_DEMO_PASSWORD', password);
    database = new DatabaseService();
    await database.onModuleInit();
  });

  afterAll(async () => {
    try {
      await database?.onModuleDestroy();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('applies the schema and seeds synthetic locations, SKUs, users, and ledger rows', async () => {
    const result = await database.query<{
      locations: number;
      skus: number;
      users: number;
      ledger_rows: number;
    }>(`
      SELECT
        (SELECT COUNT(*)::integer FROM locations) AS locations,
        (SELECT COUNT(*)::integer FROM skus) AS skus,
        (SELECT COUNT(*)::integer FROM users) AS users,
        (SELECT COUNT(*)::integer FROM stock_ledger) AS ledger_rows
    `);

    expect(result.rows[0]).toEqual({ locations: 3, skus: 6, users: 5, ledger_rows: 18 });
  });

  it('keeps demo passwords out of the stored account records', async () => {
    const result = await database.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE email = $1', [
      'manager@stocksync.test',
    ]);

    expect(result.rows[0]?.password_hash).toMatch(/^\$argon2id\$/);
    expect(result.rows[0]?.password_hash).not.toContain(password);
  });

  it('keeps migrations and synthetic seed data stable when initialization is repeated', async () => {
    await database.onModuleInit();
    const result = await database.query<{ migration_count: number; user_count: number }>(`
      SELECT
        (SELECT COUNT(*)::integer FROM schema_migrations) AS migration_count,
        (SELECT COUNT(*)::integer FROM users) AS user_count
    `);

    expect(result.rows[0]).toEqual({ migration_count: 2, user_count: 5 });
    const scalar = await database.query<{ value: number }>('SELECT 1::integer AS value');
    expect(scalar.rows).toEqual([{ value: 1 }]);
  });

  it('uses explicit memory mode and hashes the configured synthetic password', async () => {
    const result = await database.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE email = $1', [
      'manager@stocksync.test',
    ]);
    const passwordHash = result.rows[0]?.password_hash;
    if (!passwordHash) throw new Error('Configured synthetic user was not seeded');

    await expect(verify(passwordHash, password)).resolves.toBe(true);
  });
});
