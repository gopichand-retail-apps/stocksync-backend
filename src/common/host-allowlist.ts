import { ServerResponse, type IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

/** Hostnames always served, on any port. A Host header is attacker-controlled in a DNS-rebinding attack. */
const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '[::1]']);

const ENV_NAME = 'STOCKSYNC_ALLOWED_HOSTS';
const DNS_HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const BRACKETED_IPV6 = /^\[[0-9a-f:]+\]$/;

function isHostname(value: string): boolean {
  return DNS_HOSTNAME.test(value) || BRACKETED_IPV6.test(value);
}

/** Returns the lower-case hostname of a Host header (the port is ignored), or undefined if it is malformed. */
function hostnameOf(hostHeader: string | undefined): string | undefined {
  if (!hostHeader) return undefined;
  const match = /^(\[[0-9a-fA-F:]+\]|[^\s:@/\\#?[\]]+)(?::(\d{1,5}))?$/.exec(hostHeader);
  if (!match?.[1] || (match[2] !== undefined && Number(match[2]) > 65535)) return undefined;
  return match[1].toLowerCase();
}

/**
 * Parses the STOCKSYNC_ALLOWED_HOSTS comma list of extra hostnames. Fails startup on a wildcard or any entry
 * that is not a plain hostname (no scheme, port, path or userinfo), so a typo cannot silently widen access.
 */
export function parseAllowedHosts(raw: string | undefined): Set<string> {
  const hosts = new Set<string>();
  if (raw === undefined || raw.trim() === '') return hosts;
  for (const entry of raw.split(',')) {
    const host = entry.trim().toLowerCase();
    if (!isHostname(host)) {
      throw new Error(`${ENV_NAME} must be a comma list of plain hostnames (no wildcard, scheme, port or path)`);
    }
    hosts.add(host);
  }
  return hosts;
}

export function isAllowedHost(hostHeader: string | undefined, extraHosts: ReadonlySet<string>): boolean {
  const hostname = hostnameOf(hostHeader);
  return hostname !== undefined && (LOOPBACK_HOSTNAMES.has(hostname) || extraHosts.has(hostname));
}

const REFUSAL_BODY = JSON.stringify({ code: 'HOST_NOT_ALLOWED' });

/**
 * Middleware for Express and for Engine.IO polling requests: answers 421 for a Host that is not allowed.
 * Engine.IO hands middleware a body-less stub during a WebSocket upgrade; there the guard fails closed
 * instead of leaving the upgrade hanging (upgrades are normally refused earlier by `createUpgradeGuard`).
 */
export function createHostGuard(extraHosts: ReadonlySet<string>) {
  return (request: IncomingMessage, response: ServerResponse, next: (error?: unknown) => void): void => {
    if (isAllowedHost(request.headers.host, extraHosts)) return next();
    if (!(response instanceof ServerResponse)) return next(new Error('HOST_NOT_ALLOWED'));
    response.statusCode = 421;
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('X-Error-Code', 'HOST_NOT_ALLOWED');
    response.end(REFUSAL_BODY);
  };
}

/**
 * Listener for the HTTP server's `upgrade` event, registered before Engine.IO's: refuses a WebSocket upgrade
 * with the same 421 answer. The URL is rewritten so Engine.IO's own path check ignores the closed socket.
 */
export function createUpgradeGuard(extraHosts: ReadonlySet<string>) {
  return (request: IncomingMessage, socket: Duplex): void => {
    if (isAllowedHost(request.headers.host, extraHosts)) return;
    request.url = '/';
    socket.on('error', () => undefined);
    socket.end(
      [
        'HTTP/1.1 421 Misdirected Request',
        'Cache-Control: no-store',
        'Content-Type: application/json; charset=utf-8',
        'X-Error-Code: HOST_NOT_ALLOWED',
        `Content-Length: ${Buffer.byteLength(REFUSAL_BODY)}`,
        'Connection: close',
        '',
        REFUSAL_BODY,
      ].join('\r\n'),
    );
  };
}
