# StockSync Backend

![CI](https://github.com/gopichand-retail-apps/stocksync-backend/actions/workflows/ci.yml/badge.svg)

[Architecture guide](docs/architecture.md) — source map, workflows, contracts, data, security, and checks.

## Repository layout and deployment boundary

This independent repository owns StockSync's NestJS / TypeScript API and authoritative PGlite state. The UI is the separate [stocksync-frontend](https://github.com/gopichand-retail-apps/stocksync-frontend) repository. Keep the current directory names, Git histories, origins, and independent builds.

The Vercel configuration belongs to the frontend only. This API has no verified Vercel deployment adapter. The local file database is not shared durable storage for stateless function instances. Socket.IO also requires a compatible persistent connection host. Do not deploy the local simulator as a public API or point it at real records.

Use Node **24.15.0**, npm, and the committed package-lock.json. From the full Retail Apps workspace, `./scripts/Start-Apps.ps1 -App StockSync` uses the correct built/native entry after setup. From this repository alone, build with npm.cmd run build, set $env:STOCKSYNC_START_SERVER='true', then run node dist/main.js.

Health: http://127.0.0.1:5402/api/v1/health. Direct startup stores data under `data/stocksync`; the workspace launcher can select a separate app-owned path. The [API contract](docs/openapi.yaml) and [canonical architecture](docs/architecture.md) describe the existing routes and trust boundaries. The architecture guide is inside this repository.

Known release gaps: The OpenAPI duplicate mapping is corrected. Archived npm start scripts still use Unix syntax. Production sessions, persistence, retry safety, and WebSocket hosting require separate validation.

NestJS API for the StockSync multi-location inventory demo. This is a separate Git repository from the React frontend.

## Run locally

```sh
npm ci
npm run start:dev
```

The API listens on `http://127.0.0.1:5402/api/v1`. The frontend runs on port `5401` and proxies API and Socket.IO requests to this service. The API binds to loopback and is intended for local development.

## Local data and demo accounts

The database uses PGlite, an embedded PostgreSQL-compatible engine; Docker and a separate PostgreSQL server are not required. Data persists under `data/stocksync/` by default and is ignored by Git. Set `STOCKSYNC_DATA_DIR` to use another local directory, or set it to `memory://` for an isolated in-memory server. Seed records are synthetic.

Seeded users are `associate@stocksync.test`, `manager@stocksync.test`, and `auditor@stocksync.test`, plus two single-location users for isolation checks, `manager.north@stocksync.test` and `auditor.north@stocksync.test`, who are granted only Northline Store. Their demo password is `stock-demo-only`; set `STOCKSYNC_DEMO_PASSWORD` before the first seed to choose another local demo password. Passwords are stored as Argon2id hashes.

## Assigned locations (STK-02)

Users read and change stock only at locations listed in `location_grants`. The session stores only the user id;
role, `is_active` and grants are re-read on every request, so a deactivated user gets 401 `SESSION_REVOKED` (the
session and its live sockets end) and a downgraded role gets 403 `ROLE_REQUIRED` on the next request. A location
that is not granted answers 404 `LOCATION_NOT_FOUND` whether it appears in a query parameter, a body or a record
id. Socket.IO joins one room per granted location. Migration 002 backfills associates with their home location and
existing managers and auditors with every location; there is no admin route for grants yet, so they change in the
database only. The role/resource/action matrix is in [docs/architecture.md](docs/architecture.md#role-resource-and-action-matrix).

The development-only `GET /api/v1/auth/synthetic-roles` endpoint returns active role codes only.
It does not return account identities or credentials and responds with 404 in production.
Selecting a role does not bypass login: the API still authenticates credentials and owns the
server-side session and all inventory authorization checks.

## Configuration

- `PORT`: API port; defaults to `5402`.
- `WEB_ORIGIN`: optional browser-origin override. When unset or set to either StockSync local origin, both `http://127.0.0.1:5401` and `http://localhost:5401` are allowed; any other configured origin is matched exactly.
- `SESSION_SECRET`: optional session signing secret. Local mode generates a process-only value when unset; restarting the API may require signing in again.
- `STOCKSYNC_ALLOWED_HOSTS`: optional comma list of extra hostnames (no wildcard, scheme, port or path) accepted in the `Host` header besides `127.0.0.1`, `localhost` and `[::1]` on any port. Any other `Host` gets `421 {"code":"HOST_NOT_ALLOWED"}` with `Cache-Control: no-store`, including on the Socket.IO handshake; `*` or a malformed entry fails startup.
- `STOCKSYNC_DATA_DIR`: optional local PGlite data directory.
- `STOCKSYNC_DEMO_PASSWORD`: optional password used when demo users are first seeded.

Production mode is intentionally disabled until production session storage, deployment security, and the complete operational controls are configured. This demo does not connect to real inventory systems or collect analytics.

## Checks

```sh
npm test
npm run test:e2e
npm run build
npm run lint
npm run format:check
npm run test:cov
```

Unit and HTTP e2e tests are both included in coverage runs. Test apps use isolated in-memory PGlite databases; bootstrap checks use an ephemeral loopback port and HTTP e2e requests use ephemeral test servers. The API emits JSON request logs with request/trace IDs, hashed user identifiers, duration, outcome, and safe error codes; cookies, authorization headers, and request bodies are not logged. Inventory mutations are validated server-side, role-gated, idempotency-keyed, and recorded in the stock ledger.

The backend Vitest suites use one worker to bound concurrent PGlite startups. The database, bootstrap,
and two inventory HTTP specs each open one isolated in-memory fixture per suite. The inventory HTTP
fixtures reset sessions and reseed stock between cases. Live API tests close their polling clients
before shutting down the app fixture.
Coverage requires 90% in each metric overall and 95% in each metric for the inventory read, stock, and transfer services.
The lint command checks the Vitest configs for duplicate keys.

## API contract

Receipt retries use the original `Idempotency-Key` and same payload. The server rechecks
session, role, CSRF and location access, returns the original receipt on a matching replay,
and returns HTTP 409 if the payload changes under the same scoped key. The API workflow
tests verify the balance, ledger movement and rejection after logout. Transfer
receipt and reservation release also recheck location scope before returning a
stored result. A stale cycle count returns `COUNT_STALE` so the form can fetch
current stock and request a new count.

The OpenAPI 3.1 contract is maintained in [`docs/openapi.yaml`](docs/openapi.yaml).
`GET /api/v1/ledger/{id}` returns an authorized movement by ID even after it leaves
the recent results. Runtime request validation uses strict Zod schemas.

On 24 November 2026, the Stage B review corrections based on `96fbeb0df134`
passed 74 tests in the combined suite and 13 in the dedicated HTTP suite.
The configured coverage gates passed. See
[dated verification](docs/architecture.md#13-dated-verification-and-limitations)
for measured coverage and the remaining critical coverage gaps.
