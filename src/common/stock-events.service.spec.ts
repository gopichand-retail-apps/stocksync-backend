import { describe, expect, it } from 'vitest';
import type { SessionUser } from '../auth/auth.types.js';
import { inventoryEventRooms, inventoryLocationRoom, inventorySubscriptionRooms } from './stock-events.service.js';

const associate: SessionUser = {
  id: 'user-associate',
  email: 'associate@stocksync.test',
  displayName: 'Jamie Lee',
  role: 'associate',
  homeLocationId: 'loc-central',
  locationIds: ['loc-central'],
};

describe('StockSync live event room access', () => {
  it('subscribes a user to one room per granted location', () => {
    expect(inventorySubscriptionRooms(associate)).toEqual([inventoryLocationRoom('loc-central')]);
    expect(
      inventorySubscriptionRooms({ ...associate, role: 'inventory_manager', locationIds: ['loc-north', 'loc-harbor'] }),
    ).toEqual([inventoryLocationRoom('loc-north'), inventoryLocationRoom('loc-harbor')]);
  });

  it('never subscribes managers or auditors to a shared all-locations room', () => {
    for (const role of ['inventory_manager', 'auditor'] as const) {
      const rooms = inventorySubscriptionRooms({ ...associate, role, locationIds: ['loc-north'] });
      expect(rooms).toEqual([inventoryLocationRoom('loc-north')]);
    }
    expect(inventorySubscriptionRooms({ ...associate, role: 'auditor', locationIds: [] })).toEqual([]);
  });

  it('publishes a change only to the room of the changed location', () => {
    expect(inventoryEventRooms('loc-north')).toEqual([inventoryLocationRoom('loc-north')]);
  });
});
