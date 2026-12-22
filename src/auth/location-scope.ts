import { NotFoundException } from '@nestjs/common';
import type { SessionUser } from './auth.types.js';

/** One answer for "not granted" and "does not exist", so a response never discloses another location. */
export function locationNotFound(): NotFoundException {
  return new NotFoundException({ code: 'LOCATION_NOT_FOUND', message: 'Location was not found' });
}

export function assertLocationGrant(user: SessionUser, locationId: string): void {
  if (!user.locationIds.includes(locationId)) throw locationNotFound();
}

/** The locations a read may touch: the grants, narrowed to one requested location only if it is granted. */
export function resolveLocationScope(user: SessionUser, requestedLocationId?: string): string[] {
  if (requestedLocationId === undefined) return [...user.locationIds];
  assertLocationGrant(user, requestedLocationId);
  return [requestedLocationId];
}
