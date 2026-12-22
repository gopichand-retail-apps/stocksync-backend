import type { SessionUser } from './auth.types.js';
import type { Session, SessionData } from 'express-session';

declare module 'express-session' {
  interface SessionData {
    /** Only the user id is stored; role, activity and grants are re-read on every request. */
    userId?: string;
    csrfToken?: string;
  }
}

declare module 'express-serve-static-core' {
  interface Request {
    /** Set by SessionGuard from the database for the current request only. */
    authUser?: SessionUser;
  }
}

declare module 'http' {
  interface IncomingMessage {
    session: Session & Partial<SessionData>;
    sessionID: string;
  }
}
