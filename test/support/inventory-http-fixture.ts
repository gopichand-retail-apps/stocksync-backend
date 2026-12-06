import { Test } from '@nestjs/testing';
import session from 'express-session';
import { vi } from 'vitest';
import { AppModule } from '../../src/app.module.js';
import { SESSION_COOKIE_NAME } from '../../src/auth/auth.controller.js';
import { ApiExceptionFilter } from '../../src/common/api-exception.filter.js';
import { DatabaseService } from '../../src/database/database.service.js';

export async function createInventoryHttpFixture() {
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('STOCKSYNC_DATA_DIR', 'memory://');
  const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleFixture.createNestApplication();
  const store = new session.MemoryStore();
  app.setGlobalPrefix('api/v1');
  app.use(
    session({
      name: SESSION_COOKIE_NAME,
      store,
      secret: 'stocksync-http-fixture-session-secret',
      resave: false,
      saveUninitialized: false,
      cookie: { httpOnly: true, sameSite: 'lax', secure: false },
    }),
  );
  app.useGlobalFilters(new ApiExceptionFilter());
  await app.init();
  const database = app.get(DatabaseService);

  return {
    app,
    database,
    async reset() {
      store.clear();
      // The two suites own this in-memory database. Keep its schema and reset all business records.
      await database.query('TRUNCATE locations, skus, idempotency_records CASCADE');
      await database.onModuleInit();
    },
  };
}
