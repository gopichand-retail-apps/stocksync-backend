import { request } from 'node:http';

const RECORD_SEPARATOR = '\u001e';

export interface RawResponse {
  status: number;
  body: string;
}

export interface PollingClientOptions {
  port: number;
  headers: Record<string, string>;
}

function send(
  options: PollingClientOptions,
  method: 'GET' | 'POST',
  path: string,
  body?: string,
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const outgoing = request(
      {
        host: '127.0.0.1',
        port: options.port,
        method,
        path,
        headers: {
          ...options.headers,
          ...(body === undefined ? {} : { 'content-type': 'text/plain;charset=UTF-8' }),
        },
        agent: false,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
      },
    );
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

/**
 * A minimal Engine.IO v4 long-polling client. The backend declares no socket.io-client dependency, and a
 * polling client keeps every assertion deterministic: queued packets are returned by the next poll.
 */
export class PollingClient {
  private sid: string | undefined;

  constructor(private readonly options: PollingClientOptions) {}

  private get path(): string {
    return `/socket.io/?EIO=4&transport=polling${this.sid ? `&sid=${this.sid}` : ''}`;
  }

  async open(): Promise<RawResponse> {
    const response = await send(this.options, 'GET', this.path);
    if (response.status === 200 && response.body.startsWith('0')) {
      this.sid = (JSON.parse(response.body.slice(1)) as { sid: string }).sid;
    }
    return response;
  }

  /** Opens the default namespace and returns the server's answer packet (`40…` accepted, `44…` refused). */
  async connectNamespace(): Promise<string> {
    await send(this.options, 'POST', this.path, '40');
    const [answer] = await this.poll();
    return answer ?? '';
  }

  /** Sends an Engine.IO close packet, as a browser does when the page goes away. */
  async close(): Promise<void> {
    if (!this.sid) return;
    const path = this.path;
    this.sid = undefined;
    await send(this.options, 'POST', path, '1');
  }

  /** Posts an arbitrary body to the polling transport (used to probe the message size bound). */
  postRaw(body: string): Promise<RawResponse> {
    return send(this.options, 'POST', this.path, body);
  }

  /** Returns the packets already queued by the server; only call when at least one is expected. */
  async poll(): Promise<string[]> {
    const response = await send(this.options, 'GET', this.path);
    return response.status === 200 ? response.body.split(RECORD_SEPARATOR) : [`HTTP ${response.status}`];
  }
}
