import { EventEmitter } from 'node:events';
import type { Server } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { createAdaptorServer } from '@hono/node-server';
import { afterEach, describe, expect, it } from 'vitest';
import type { Logger } from '../../../src/server/contracts.ts';
import { limitConnections } from '../../../src/server/security/connections.ts';

const warnings: string[] = [];
const log: Logger = { info() {}, warn: (_, more) => warnings.push(String(more?.from)), error() {} };
afterEach(() => void warnings.splice(0));

class FakeSocket extends EventEmitter {
  isOpen = true;
  constructor(readonly remoteAddress: string) {
    super();
  }
  destroy() {
    this.isOpen = false;
    this.emit('close');
  }
}

describe('one address', () => {
  const start = (trustProxy: number) => {
    const server = new EventEmitter();
    limitConnections(server as Server, { trustProxy }, log, { perAddress: 2 });
    return (address: string) => {
      const socket = new FakeSocket(address);
      server.emit('connection', socket);
      return socket;
    };
  };

  it('gets a share of the connections, and a new one when it closes one', () => {
    const open = start(0);
    const first = open('9.9.9.9');
    // The same address on a socket that takes IPv4 and IPv6.
    expect(open('::ffff:9.9.9.9').isOpen).toBe(true);
    expect(open('9.9.9.9').isOpen).toBe(false);
    expect(open('9.9.9.9').isOpen).toBe(false);
    expect(open('8.8.8.8').isOpen).toBe(true);
    first.destroy();
    expect(open('9.9.9.9').isOpen).toBe(true);
    expect(open('9.9.9.9').isOpen).toBe(false);
    expect(warnings).toEqual(['one address']);
  });

  it('is a whole /64 with IPv6', () => {
    const open = start(0);
    open('2606:4700:1:2::1');
    open('2606:4700:1:2::2');
    expect(open('2606:4700:1:2::3').isOpen).toBe(false);
    expect(open('2606:4700:1:3::1').isOpen).toBe(true);
  });

  it('may be a proxy that brings everybody', () => {
    for (const [trustProxy, address] of [
      [1, '9.9.9.9'],
      [0, '172.18.0.1'],
      [0, '127.0.0.1'],
    ] as const) {
      const open = start(trustProxy);
      for (let i = 0; i < 5; i++) expect(open(address).isOpen).toBe(true);
    }
    expect(warnings).toEqual([]);
  });
});

describe('a real server', () => {
  async function start(options: object, trustProxy = 0) {
    const server = createAdaptorServer({
      fetch: () => new Response('hello'),
      serverOptions: { connectionsCheckingInterval: 50 },
    }) as Server;
    limitConnections(server, { trustProxy }, log, options);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const dial = (send = '') => {
      const socket = connect(port, '127.0.0.1');
      let text = '';
      socket.on('data', (data) => {
        text += data;
      });
      socket.on('error', () => {});
      if (send) socket.write(send);
      const ended = new Promise<string>((resolve) => socket.once('close', () => resolve(text)));
      return { socket, ended };
    };
    const stop = () => {
      server.closeAllConnections();
      server.close();
    };
    return { server, dial, stop };
  }

  it('refuses more connections than it can hold, and says so once', async () => {
    const { dial, stop } = await start({ total: 2 });
    const request = 'GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n';
    const open = [dial(), dial()];
    await Promise.all(open.map(({ socket }) => new Promise((resolve) => socket.once('connect', resolve))));
    expect(await dial(request).ended).toBe('');
    expect(await dial(request).ended).toBe('');
    expect(warnings).toEqual(['everywhere']);
    open[0]!.socket.destroy();
    await expect.poll(() => dial(request).ended).toContain('hello');
    stop();
  });

  it('closes a connection that never finishes its headers', async () => {
    const { server, dial, stop } = await start({});
    expect(server.headersTimeout).toBeLessThanOrEqual(30_000);
    server.headersTimeout = 100;
    expect(await dial('GET / HTTP/1.1\r\nHost:').ended).toMatch(/^HTTP\/1\.1 408 /);
    expect(await dial().ended).toMatch(/^(HTTP\/1\.1 408 |$)/);
    stop();
  });

  it('keeps unused connections longer than a proxy does', async () => {
    const direct = await start({});
    const proxied = await start({}, 1);
    expect(direct.server.keepAliveTimeout).toBeLessThanOrEqual(10_000);
    // Caddy closes them after two minutes, nginx after one.
    expect(proxied.server.keepAliveTimeout).toBeGreaterThan(120_000);
    direct.stop();
    proxied.stop();
  });
});
