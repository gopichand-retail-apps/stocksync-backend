import { describe, expect, it, vi } from 'vitest';
import { ServerResponse } from 'node:http';
import { createHostGuard, createUpgradeGuard, isAllowedHost, parseAllowedHosts } from './host-allowlist.js';

describe('Host allowlist', () => {
  const none = new Set<string>();

  it('allows the loopback hostnames on any port, in any case', () => {
    for (const host of [
      '127.0.0.1',
      '127.0.0.1:5402',
      'localhost',
      'localhost:1',
      'LocalHost:65535',
      '[::1]',
      '[::1]:5402',
    ]) {
      expect(isAllowedHost(host, none), host).toBe(true);
    }
  });

  it('refuses other hosts, look-alikes, malformed values and a missing Host', () => {
    for (const host of [
      undefined,
      '',
      'evil.example',
      'evil.example:5402',
      '127.0.0.1.evil.example',
      'localhost.evil.example',
      'localhost.',
      'localhost@evil.example',
      'evil.example@localhost',
      '127.0.0.2',
      '0.0.0.0',
      '[::2]',
      'localhost:abc',
      'localhost:99999',
      'localhost:5402/path',
      'local host',
    ]) {
      expect(isAllowedHost(host, none), String(host)).toBe(false);
    }
  });

  it('allows configured hostnames on any port and nothing else about them', () => {
    const extra = new Set(['stocksync.local']);

    expect(isAllowedHost('stocksync.local', extra)).toBe(true);
    expect(isAllowedHost('StockSync.Local:8443', extra)).toBe(true);
    expect(isAllowedHost('stocksync.local.evil.example', extra)).toBe(false);
    expect(isAllowedHost('evil.stocksync.local', extra)).toBe(false);
  });

  it('parses a comma list into lower-case hostnames and treats an empty value as none', () => {
    expect([...parseAllowedHosts(undefined)]).toEqual([]);
    expect([...parseAllowedHosts('')]).toEqual([]);
    expect([...parseAllowedHosts(' StockSync.Local , api.test ,[::1]')]).toEqual([
      'stocksync.local',
      'api.test',
      '[::1]',
    ]);
  });

  it.each([
    ['*', 'wildcard'],
    ['stocksync.local,*', 'wildcard in a list'],
    ['*.example.test', 'wildcard prefix'],
    ['http://stocksync.local', 'scheme'],
    ['stocksync.local:5402', 'port'],
    ['stocksync.local/path', 'path'],
    ['a,,b', 'empty entry'],
    ['bad host', 'whitespace'],
    ['user@stocksync.local', 'userinfo'],
    ['-bad.test', 'leading hyphen'],
  ])('rejects %j at startup (%s)', (value) => {
    expect(() => parseAllowedHosts(value)).toThrow(/STOCKSYNC_ALLOWED_HOSTS/);
  });

  it('answers 421 HOST_NOT_ALLOWED with no-store and does not call next', () => {
    const guard = createHostGuard(none);
    const headers: Record<string, string> = {};
    const response = Object.assign(Object.create(ServerResponse.prototype), {
      setHeader: (name: string, value: string) => (headers[name.toLowerCase()] = value),
      end: vi.fn(),
    });
    const next = vi.fn();

    guard({ headers: { host: 'evil.example' } } as never, response, next);

    expect(response.statusCode).toBe(421);
    expect(headers['cache-control']).toBe('no-store');
    expect(headers['x-error-code']).toBe('HOST_NOT_ALLOWED');
    expect(response.end).toHaveBeenCalledWith(JSON.stringify({ code: 'HOST_NOT_ALLOWED' }));
    expect(next).not.toHaveBeenCalled();
  });

  it('fails closed on the body-less response Engine.IO uses for a WebSocket upgrade', () => {
    const next = vi.fn();

    createHostGuard(none)({ headers: { host: 'evil.example' } } as never, { end: vi.fn() } as never, next);

    expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: 'HOST_NOT_ALLOWED' }));
  });

  it('calls next for an allowed host', () => {
    const next = vi.fn();

    createHostGuard(none)({ headers: { host: '127.0.0.1:5402' } } as never, {} as never, next);

    expect(next).toHaveBeenCalledOnce();
  });

  it('refuses a WebSocket upgrade with 421 and hides the request from Engine.IO', () => {
    const socket = { on: vi.fn(), end: vi.fn() };
    const request = { headers: { host: 'evil.example' }, url: '/socket.io/?EIO=4' };

    createUpgradeGuard(none)(request as never, socket as never);

    expect(socket.end).toHaveBeenCalledOnce();
    const written = String(socket.end.mock.calls[0]?.[0]);
    expect(written).toMatch(/^HTTP\/1\.1 421 Misdirected Request\r\n/);
    expect(written).toContain('Cache-Control: no-store');
    expect(written.endsWith('{"code":"HOST_NOT_ALLOWED"}')).toBe(true);
    expect(request.url).toBe('/');
  });

  it('leaves an upgrade with an allowed host untouched', () => {
    const socket = { on: vi.fn(), end: vi.fn() };
    const request = { headers: { host: 'localhost:5402' }, url: '/socket.io/?EIO=4' };

    createUpgradeGuard(none)(request as never, socket as never);

    expect(socket.end).not.toHaveBeenCalled();
    expect(request.url).toBe('/socket.io/?EIO=4');
  });
});
