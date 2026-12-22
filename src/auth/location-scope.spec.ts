import { NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import type { SessionUser } from './auth.types.js';
import { assertLocationGrant, resolveLocationScope } from './location-scope.js';

const user: SessionUser = {
  id: 'user-1',
  email: 'user@stocksync.test',
  displayName: 'User',
  role: 'inventory_manager',
  homeLocationId: 'loc-a',
  locationIds: ['loc-a', 'loc-b'],
};

describe('location grant scope', () => {
  it('returns every granted location when none is requested', () => {
    expect(resolveLocationScope(user)).toEqual(['loc-a', 'loc-b']);
    expect(resolveLocationScope({ ...user, locationIds: [] })).toEqual([]);
  });

  it('narrows to one requested location only when it is granted', () => {
    expect(resolveLocationScope(user, 'loc-b')).toEqual(['loc-b']);
  });

  it('answers 404 LOCATION_NOT_FOUND for a location the user is not granted, existing or not', () => {
    for (const requested of ['loc-c', 'loc-missing', '']) {
      expect(() => resolveLocationScope(user, requested)).toThrow(NotFoundException);
    }
    expect(() => assertLocationGrant(user, 'loc-c')).toThrow(NotFoundException);
    expect(() => assertLocationGrant(user, 'loc-a')).not.toThrow();
    try {
      assertLocationGrant(user, 'loc-c');
    } catch (error) {
      expect((error as NotFoundException).getResponse()).toMatchObject({ code: 'LOCATION_NOT_FOUND' });
    }
  });
});
