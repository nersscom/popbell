import '../admin/browser.ts';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAdaptorServer } from '@hono/node-server';
import { describe, expect, it, vi } from 'vitest';
import { deploymentEn, deploymentZh } from '../../../src/admin/i18n/sections/deployment.ts';
import { judgeDeployment, measureStream } from '../../../src/admin/lib/deployment.ts';
import { createApp } from '../../../src/server/app.ts';
import type { Config } from '../../../src/server/contracts.ts';
import type { DeploymentFacts, Invitation } from '../../../src/shared/api.ts';
import { Client, status } from '../core/client.ts';
import { testServices } from '../core/helpers.ts';

const realFetch = fetch;
const GB = 1024 ** 3;
const FINE: DeploymentFacts = {
  publicUrl: 'https://popbell.example.com',
  origin: 'https://popbell.example.com',
  https: true,
  trustProxy: 1,
  forwardedFor: 1,
  client: 'public',
  dataWritable: true,
  freeDisk: 40 * GB,
  browser: 'off',
};
const LIVE = [10, 262, 511, 760];
const at = (origin: string) => ({ origin, protocol: new URL(origin).protocol });

/** What is not in order, worst first. */
const judge = (
  facts: Partial<DeploymentFacts> = {},
  origin = 'https://popbell.example.com',
  timing: number[] | null = LIVE,
) =>
  judgeDeployment({ ...FINE, origin, ...facts }, timing, at(origin))
    .filter(({ level }) => level !== 'ok')
    .map(({ id, level }) => `${level} ${id}`);

describe('judgeDeployment', () => {
  it('finds nothing wrong with a proper installation, and says what is fine', () => {
    const findings = judgeDeployment(FINE, LIVE, at('https://popbell.example.com'));
    expect(findings.map(({ id, level }) => `${level} ${id}`)).toEqual([
      'ok https',
      'ok publicUrl',
      'ok proxy',
      'ok stream',
      'ok disk',
    ]);
  });

  it('takes a trial on this machine for what it is', () => {
    const trial = {
      publicUrl: null,
      trustProxy: 0,
      forwardedFor: 0,
      client: 'private',
      https: false,
    } as const;
    expect(judge(trial, 'http://localhost:8787')).toEqual(['warn localOnly']);
    expect(judge(trial, 'http://[::1]:8787')).toEqual(['warn localOnly']);
    expect(judge(trial, 'http://192.168.1.20:8787')).toEqual([
      'warn localOnly',
      'warn noHttps',
      'warn publicUrlMissing',
    ]);
  });

  it('sees a public address without HTTPS', () => {
    const open = { publicUrl: null, trustProxy: 0, forwardedFor: 0, https: false } as const;
    expect(judge(open, 'http://203.0.113.9:8787')).toEqual(['problem noHttps', 'warn publicUrlMissing']);
    // The address in use is fine, but the embed code would lead to the other one.
    expect(judge({ publicUrl: 'http://popbell.example.com' })).toEqual([
      'problem noHttps',
      'warn publicUrlDiffers',
    ]);
  });

  it('does not judge the proxy from an address that goes around it', () => {
    expect(judge({ forwardedFor: 0, client: 'private' }, 'http://localhost:9000')).toEqual([
      'warn publicUrlDiffers',
    ]);
  });

  it('sees every way in which proxy and settings can disagree', () => {
    expect(judge({ trustProxy: 0 })).toEqual(['problem proxyUntrusted']);
    expect(judge({ forwardedFor: 0 })).toEqual(['problem proxySilent']);
    // Nothing tells of a proxy, but this server cannot speak HTTPS by itself.
    expect(judge({ forwardedFor: 0, trustProxy: 0 })).toEqual(['problem proxySilent']);
    expect(judge({ forwardedFor: 2 })).toEqual(['warn proxyCount']);
    expect(judge({ trustProxy: 2 })).toEqual(['warn proxyCount']);
    expect(judge({ origin: 'http://127.0.0.1:8787' })).toEqual(['warn proxyHeaders']);
    expect(judge({ client: 'private' })).toEqual(['warn sharedAddress']);
  });

  it('tells a stream that arrives bit by bit from one that was held back', () => {
    expect(judge({}, undefined, [800, 801, 801, 802])).toEqual(['problem streamBuffered']);
    expect(judge({}, undefined, [300, 480, 700, 910])).toEqual([]);
    expect(judge({}, undefined, [10, 260])).toEqual(['warn streamFailed']);
    expect(judge({}, undefined, null)).toEqual(['warn streamFailed']);
  });

  it('warns before the disk is full, and puts the worst first', () => {
    expect(judge({ freeDisk: 0.9 * GB })).toEqual(['warn diskLow']);
    expect(judge({ freeDisk: null })).toEqual([]);
    expect(judge({ freeDisk: 0.1 * GB, dataWritable: false, forwardedFor: 3 })).toEqual([
      'problem dataReadOnly',
      'problem diskLow',
      'warn proxyCount',
    ]);
  });
});

describe('the texts of the findings', () => {
  const { values } = judgeDeployment(FINE, LIVE, at('https://popbell.example.com'))[0]!;
  const ids = Object.keys(deploymentZh.findings) as (keyof typeof deploymentZh.findings)[];

  it('say for everything that is wrong what visitors notice and what to do', () => {
    const fine = ids.filter((id) => !deploymentZh.findings[id](values).fix);
    expect(fine).toEqual(['https', 'publicUrl', 'proxy', 'stream', 'disk']);
    for (const id of ids) {
      const [zh, en] = [deploymentZh.findings[id](values), deploymentEn.findings[id](values)];
      expect(Object.keys(en), id).toEqual(Object.keys(zh));
      expect(Boolean(zh.effect), id).toBe(Boolean(zh.fix));
      expect(Object.values(en).join(), id).not.toMatch(/\p{Script=Han}|undefined/u);
    }
  });

  it('give the command and the setting that fit', () => {
    const [first] = judgeDeployment(
      { ...FINE, publicUrl: 'http://popbell.example.com' },
      LIVE,
      at('http://popbell.example.com'),
    );
    expect(first!.id).toBe('noHttps');
    expect(deploymentZh.findings.noHttps(first!.values).code).toBe('./start.sh popbell.example.com');
    expect(deploymentEn.findings.proxyUntrusted(first!.values).code).toBe('POPBELL_TRUST_PROXY=1');
  });
});

describe('GET /system/deployment', () => {
  const start = async (over: Partial<Config>) => {
    const { services } = testServices({ adminPassword: 'a long password', ...over });
    services.knowledge.browser = () => 'off';
    const client = new Client(createApp(services));
    await client.signIn('login', { password: 'a long password' });
    const ask = async (headers: Record<string, string>) =>
      (await client.send('GET', 'system/deployment', undefined, headers)).json() as Promise<DeploymentFacts>;
    return { client, ask };
  };

  it('tells what arrived with this request', async () => {
    const { ask } = await start({ trustProxy: 1, publicUrl: 'https://popbell.example.com', dataDir: '/tmp' });
    const headers = { Host: '127.0.0.1:8787', 'X-Forwarded-For': '10.0.0.1, 93.184.215.14' };
    expect(
      await ask({ ...headers, 'X-Forwarded-Host': 'Popbell.example.com', 'X-Forwarded-Proto': 'https' }),
    ).toEqual({
      publicUrl: 'https://popbell.example.com',
      origin: 'https://popbell.example.com',
      https: true,
      trustProxy: 1,
      forwardedFor: 2,
      client: 'public',
      dataWritable: true,
      freeDisk: expect.any(Number),
      browser: 'off',
    });
    expect(await ask({ ...headers, 'X-Forwarded-For': '2001:4860:4860::8888' })).toMatchObject({
      origin: 'http://127.0.0.1:8787',
      forwardedFor: 1,
      client: 'public',
    });
    expect(await ask({ ...headers, 'X-Forwarded-For': '192.168.1.5' })).toMatchObject({ client: 'private' });
  });

  it('does not believe the headers without a trusted proxy, but counts them', async () => {
    const { ask } = await start({ dataDir: '/nonexistent' });
    const headers = {
      Host: 'popbell.example.com',
      'X-Forwarded-For': '93.184.215.14',
      'X-Forwarded-Proto': 'https',
    };
    expect(await ask(headers)).toMatchObject({
      publicUrl: null,
      origin: 'http://popbell.example.com',
      https: false,
      forwardedFor: 1,
      client: 'private',
      dataWritable: false,
      freeDisk: null,
    });
  });

  it('is for owners only', async () => {
    const { client } = await start({});
    const { code } = await client.ok<Invitation>('POST', 'users', {
      login: 'mei',
      name: 'Mei',
      role: 'editor',
    });
    const editor = await new Client(client.app).signIn('join', { code, password: 'another password' });
    expect(await status(editor.send('GET', 'system/deployment'))).toBe(403);
    expect(await status(editor.send('GET', 'system/stream-test'))).toBe(403);
    expect(await status(new Client(client.app).send('GET', 'system/deployment'))).toBe(401);
  });

  it('lets the console tell a proxy that streams from one that collects the answer first', async () => {
    const { client } = await start({});
    const server = createAdaptorServer({ fetch: client.app.fetch }) as Server;
    const target = await listen(server);
    const proxy = createServer(async (req, res) => {
      const answer = await realFetch(target + req.url, { headers: { cookie: client.cookie } });
      res.writeHead(answer.status);
      res.end(Buffer.from(await answer.arrayBuffer()));
    });
    const held = await listen(proxy);

    const measureAt = (base: string) => {
      vi.stubGlobal('fetch', (path: string) =>
        realFetch(base + path, { headers: { cookie: client.cookie } }),
      );
      return measureStream().finally(() => vi.stubGlobal('fetch', realFetch));
    };
    expect(judge({}, undefined, await measureAt(target))).toEqual([]);
    expect(judge({}, undefined, await measureAt(held))).toEqual(['problem streamBuffered']);
    client.cookies.clear();
    expect(await measureAt(target)).toBeNull();
    proxy.close();
    server.close();
  });
});

function listen(server: Server): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    });
  });
}
