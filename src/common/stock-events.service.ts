import { Injectable } from '@nestjs/common';
import type { SessionUser } from '../auth/auth.types.js';

export function inventoryLocationRoom(locationId: string): string {
  return `stocksync:location:${locationId}`;
}

/** One room per granted location; no user joins a shared all-locations room. */
export function inventorySubscriptionRooms(user: SessionUser): string[] {
  return user.locationIds.map(inventoryLocationRoom);
}

export function inventoryEventRooms(locationId: string): string[] {
  return [inventoryLocationRoom(locationId)];
}

export interface StockChangedEvent {
  locationId: string;
  skuId: string;
  version: number;
  eventType: 'receipt' | 'transfer' | 'cycle_count' | 'adjustment' | 'reservation';
}

@Injectable()
export class StockEventsService {
  private publisher: ((event: StockChangedEvent) => void) | undefined;

  attachPublisher(publisher: (event: StockChangedEvent) => void): void {
    this.publisher = publisher;
  }

  publish(event: StockChangedEvent): void {
    this.publisher?.(event);
  }
}
