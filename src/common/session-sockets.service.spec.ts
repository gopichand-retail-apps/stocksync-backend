import { describe, expect, it, vi } from 'vitest';
import { SessionSocketRegistry, type LiveSocket } from './session-sockets.service.js';

function fakeSocket(id: string) {
  return {
    id,
    join: vi.fn<LiveSocket['join']>(),
    leave: vi.fn<LiveSocket['leave']>(),
    disconnect: vi.fn<LiveSocket['disconnect']>(),
  };
}

describe('SessionSocketRegistry', () => {
  it('disconnects every socket of one session and no other', () => {
    const registry = new SessionSocketRegistry();
    const first = fakeSocket('a');
    const second = fakeSocket('b');
    const other = fakeSocket('c');
    registry.track('session-1', first, []);
    registry.track('session-1', second, []);
    registry.track('session-2', other, []);

    expect(registry.disconnectSession('session-1')).toBe(2);

    expect(first.disconnect).toHaveBeenCalledWith(true);
    expect(second.disconnect).toHaveBeenCalledWith(true);
    expect(other.disconnect).not.toHaveBeenCalled();
    expect(registry.disconnectSession('session-1')).toBe(0);
  });

  it('forgets a socket once it is released', () => {
    const registry = new SessionSocketRegistry();
    const socket = fakeSocket('a');
    registry.track('session-1', socket, []);

    registry.release('a');
    registry.release('unknown');

    expect(registry.disconnectSession('session-1')).toBe(0);
    expect(socket.disconnect).not.toHaveBeenCalled();
  });

  it('moves a session between rooms by joining new and leaving dropped ones only', async () => {
    const registry = new SessionSocketRegistry();
    const socket = fakeSocket('a');
    registry.track('session-1', socket, ['room-a', 'room-b']);

    await registry.syncSession('session-1', ['room-b', 'room-c']);

    expect(socket.leave).toHaveBeenCalledExactlyOnceWith('room-a');
    expect(socket.join).toHaveBeenCalledExactlyOnceWith('room-c');
    await registry.syncSession('session-1', ['room-b', 'room-c']);
    expect(socket.join).toHaveBeenCalledTimes(1);
    await expect(registry.syncSession('session-unknown', [])).resolves.toBeUndefined();
  });

  it('admits at most five sockets per session and refuses the next without tracking it', () => {
    const registry = new SessionSocketRegistry();
    for (let index = 0; index < 5; index += 1) {
      expect(registry.track('session-1', fakeSocket(`s${index}`), [])).toBe(true);
    }

    expect(registry.track('session-1', fakeSocket('s5'), [])).toBe(false);
    expect(registry.track('session-2', fakeSocket('other'), [])).toBe(true);
    expect(registry.count()).toBe(6);
    expect(registry.disconnectSession('session-1')).toBe(5);
  });

  it('caps the total at 200 sockets and frees a slot on release', () => {
    const registry = new SessionSocketRegistry();
    for (let index = 0; index < 200; index += 1) {
      expect(registry.track(`session-${index}`, fakeSocket(`s${index}`), [])).toBe(true);
    }

    expect(registry.track('session-extra', fakeSocket('extra'), [])).toBe(false);
    registry.release('s0');
    expect(registry.track('session-extra', fakeSocket('extra'), [])).toBe(true);
    expect(registry.count()).toBe(200);
  });

  it('accepts custom limits and does not count a re-tracked socket twice', () => {
    const registry = new SessionSocketRegistry({ perSession: 1, total: 2 });
    const socket = fakeSocket('a');

    expect(registry.track('session-1', socket, [])).toBe(true);
    expect(registry.track('session-1', socket, [])).toBe(true);
    expect(registry.track('session-1', fakeSocket('b'), [])).toBe(false);
    expect(registry.count()).toBe(1);
  });
});
