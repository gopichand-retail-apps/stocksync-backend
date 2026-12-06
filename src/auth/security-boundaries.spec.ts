import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import { describe, expect, it, vi } from 'vitest';
import { SessionSocketRegistry } from '../common/session-sockets.service.js';
import type { SessionUser } from './auth.types.js';
import type { AuthService } from './auth.service.js';
import { CsrfGuard } from './csrf.guard.js';
import { RequireRoles } from './roles.decorator.js';
import { RolesGuard } from './roles.guard.js';
import { SessionGuard } from './session.guard.js';
import { SessionService } from './session.service.js';

class UnrestrictedController {
  handle() {}
}

@RequireRoles('inventory_manager')
class ManagerController {
  handle() {}
}

function context(request: object, controller = UnrestrictedController, response: object = {}) {
  return new ExecutionContextHost([request, response], controller, () => undefined);
}

const manager: SessionUser = {
  id: 'manager-1',
  email: 'manager@stocksync.test',
  displayName: 'Morgan Patel',
  role: 'inventory_manager',
  homeLocationId: 'loc-central',
  locationIds: ['loc-central'],
};

describe('StockSync authorization guards', () => {
  function sessionGuardFixture(loaded: SessionUser | undefined) {
    const loadActiveUser = vi.fn(async () => loaded);
    const registry = new SessionSocketRegistry();
    const disconnect = vi.spyOn(registry, 'disconnectSession');
    const sync = vi.spyOn(registry, 'syncSession');
    const guard = new SessionGuard(
      { loadActiveUser } as unknown as AuthService,
      new SessionService(registry),
      registry,
    );
    return { guard, loadActiveUser, disconnect, sync };
  }

  function revocableRequest(userId: string | undefined) {
    const destroy = vi.fn((callback: (error?: Error | null) => void) => callback());
    return { session: { userId, destroy }, sessionID: 'session-1', destroy };
  }

  it('rejects anonymous requests without touching the database', async () => {
    const { guard, loadActiveUser } = sessionGuardFixture(manager);

    await expect(guard.canActivate(context({ session: {} }))).rejects.toThrow(UnauthorizedException);
    expect(loadActiveUser).not.toHaveBeenCalled();
  });

  it('reloads the user on every request and exposes the fresh record to later guards', async () => {
    const { guard, loadActiveUser, sync } = sessionGuardFixture(manager);
    const request: Record<string, unknown> = { session: { userId: 'manager-1' }, sessionID: 'session-1' };

    await expect(guard.canActivate(context(request))).resolves.toBe(true);
    await expect(guard.canActivate(context(request))).resolves.toBe(true);

    expect(loadActiveUser).toHaveBeenCalledTimes(2);
    expect(request.authUser).toEqual(manager);
    expect(sync).toHaveBeenCalledWith('session-1', ['stocksync:location:loc-central']);
  });

  it('ends the session, drops its sockets and answers SESSION_REVOKED for a missing user', async () => {
    const { guard, disconnect } = sessionGuardFixture(undefined);
    const request = revocableRequest('manager-1');
    const clearCookie = vi.fn();

    const outcome = guard.canActivate(context(request, UnrestrictedController, { clearCookie }));

    await expect(outcome).rejects.toMatchObject({ response: { code: 'SESSION_REVOKED' }, status: 401 });
    expect(request.destroy).toHaveBeenCalledOnce();
    expect(clearCookie).toHaveBeenCalledWith('stocksync.sid', { httpOnly: true, sameSite: 'lax' });
    expect(disconnect).toHaveBeenCalledWith('session-1');
  });

  it('allows routes without role metadata and enforces declared manager roles on the reloaded role', () => {
    const guard = new RolesGuard(new Reflector());
    const associate = { ...manager, role: 'associate' as const };

    expect(guard.canActivate(context({}))).toBe(true);
    expect(guard.canActivate(context({ authUser: manager }, ManagerController))).toBe(true);
    expect(() => guard.canActivate(context({}, ManagerController))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(context({ authUser: associate }, ManagerController))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(context({ session: { user: manager } }, ManagerController))).toThrow(
      ForbiddenException,
    );
  });

  it('requires a matching CSRF token for state-changing requests', () => {
    const guard = new CsrfGuard();

    expect(
      guard.canActivate(
        context({
          session: { csrfToken: 'csrf-token' },
          header: () => 'csrf-token',
        }),
      ),
    ).toBe(true);
    expect(() => guard.canActivate(context({ session: {}, header: () => 'csrf-token' }))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(context({ session: { csrfToken: 'csrf-token' }, header: () => undefined }))).toThrow(
      ForbiddenException,
    );
    expect(() => guard.canActivate(context({ session: { csrfToken: 'csrf-token' }, header: () => 'short' }))).toThrow(
      ForbiddenException,
    );
    expect(() =>
      guard.canActivate(context({ session: { csrfToken: 'csrf-token' }, header: () => 'wrong-token' })),
    ).toThrow(ForbiddenException);
  });
});
