export type UserRole = 'associate' | 'inventory_manager' | 'auditor';

/** The current user, rebuilt from the database on every request (never cached in the session). */
export interface SessionUser {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  homeLocationId: string;
  /** Locations the user may read and act at (location_grants). */
  locationIds: string[];
}

/** The user fields the API returns; grants stay server-side. */
export type PublicUser = Omit<SessionUser, 'locationIds'>;

export function toPublicUser(user: SessionUser): PublicUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    role: user.role,
    homeLocationId: user.homeLocationId,
  };
}
