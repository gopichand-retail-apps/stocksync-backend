import { Injectable } from '@nestjs/common';
import type { Request, Response } from 'express';
import { SessionSocketRegistry } from '../common/session-sockets.service.js';
import { SESSION_COOKIE_NAME } from './session.constants.js';

/** Session lifecycle that must also reach the session's live sockets. */
@Injectable()
export class SessionService {
  constructor(private readonly sockets: SessionSocketRegistry) {}

  /** Replaces the session id at sign-in; sockets of the previous session are closed. */
  async rotate(request: Request): Promise<void> {
    const previousId = request.sessionID;
    await new Promise<void>((resolve, reject) => {
      request.session.regenerate((error) => (error ? reject(error) : resolve()));
    });
    if (previousId) this.sockets.disconnectSession(previousId);
  }

  /** Destroys the session, clears its cookie and disconnects its sockets (logout and revocation). */
  async end(request: Request, response: Response): Promise<void> {
    const sessionId = request.sessionID;
    await new Promise<void>((resolve, reject) => {
      request.session.destroy((error) => (error ? reject(error) : resolve()));
    });
    response.clearCookie(SESSION_COOKIE_NAME, { httpOnly: true, sameSite: 'lax' });
    this.sockets.disconnectSession(sessionId);
  }
}
