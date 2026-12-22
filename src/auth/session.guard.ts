import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { SessionSocketRegistry } from '../common/session-sockets.service.js';
import { inventorySubscriptionRooms } from '../common/stock-events.service.js';
import { AuthService } from './auth.service.js';
import { SessionService } from './session.service.js';

/**
 * Re-reads the user (role, activity, grants) on every request. A deactivated or missing user loses the
 * session at once; a changed role or grant list applies to this request and to the session's live sockets.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly sockets: SessionSocketRegistry,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const userId = request.session.userId;
    if (!userId) {
      throw new UnauthorizedException({ code: 'AUTH_REQUIRED', message: 'Sign in to continue' });
    }

    const user = await this.auth.loadActiveUser(userId);
    if (!user) {
      await this.sessions.end(request, http.getResponse<Response>());
      throw new UnauthorizedException({ code: 'SESSION_REVOKED', message: 'Your access has changed; sign in again' });
    }

    request.authUser = user;
    await this.sockets.syncSession(request.sessionID, inventorySubscriptionRooms(user));
    return true;
  }
}
