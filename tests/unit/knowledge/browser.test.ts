import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Logger } from '../../../src/server/contracts.ts';
import {
  type Browser,
  BrowserUnavailable,
  createBrowser,
} from '../../../src/server/knowledge/browser/index.ts';
import { fakeChrome } from './fixtures/chrome.ts';
import { until } from './helpers.ts';

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const step of cleanup.splice(0).reverse()) await step();
});

const profiles = () =>
  readdirSync(tmpdir()).filter((name) => name.startsWith(`popbell-browser-${process.pid}-`));

function browserWith(script: string, over: { sandbox?: boolean; startMs?: number } = {}) {
  const chrome = fakeChrome(script);
  const errors: string[] = [];
  const log: Logger = { info() {}, warn() {}, error: (message) => void errors.push(message) };
  const browser = createBrowser({
    config: {
      chromePath: chrome.path,
      chromeSandbox: over.sandbox ?? true,
      allowPrivateNetwork: false,
      version: 'test',
    },
    log,
    fetch: async () => {
      throw new Error('not used');
    },
    startMs: over.startMs,
  });
  cleanup.push(chrome.remove, () => browser.close());
  return { browser, errors, path: chrome.path };
}

const visit = (browser: Browser, signal = new AbortController().signal) =>
  browser.read(
    {
      url: 'https://a.example/',
      lang: '',
      open: async () => {
        throw new Error('not used');
      },
    },
    signal,
  );

describe('starting the browser', () => {
  it('is off, or missing, without a program', async () => {
    const config = { chromeSandbox: true, allowPrivateNetwork: false, version: 'test' };
    const deps = { log: { info() {}, warn() {}, error() {} }, fetch: undefined as never };
    const off = createBrowser({ ...deps, config: { ...config, chromePath: '' } });
    const missing = createBrowser({ ...deps, config: { ...config, chromePath: '/nowhere/chrome' } });
    expect([off.state(), off.isUsable()]).toEqual(['off', false]);
    expect([missing.state(), missing.isUsable()]).toEqual(['missing', false]);
    await expect(visit(missing)).rejects.toThrow(BrowserUnavailable);
  });

  it('gives it no secrets, no port and no way out', async () => {
    const record = join(tmpdir(), `popbell-fake-record-${process.pid}.json`);
    cleanup.push(() => rmSync(record, { force: true }));
    vi.stubEnv('POPBELL_SECRET', 'do not tell');
    vi.stubEnv('POPBELL_LLM_API_KEY', 'do not tell');
    const { browser } = browserWith(`
      fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({ env: process.env, args: process.argv, cwd: process.cwd() }));
      process.exit(1);`);
    await expect(visit(browser)).rejects.toThrow(BrowserUnavailable);
    const text = readFileSync(record, 'utf8');
    const { env, args, cwd } = JSON.parse(text) as {
      env: Record<string, string>;
      args: string[];
      cwd: string;
    };
    expect(text).not.toContain('do not tell');
    expect(env.HOME).toBe(cwd);
    expect(args).toContain('--remote-debugging-pipe');
    expect(args).toContain('--host-resolver-rules=MAP * ~NOTFOUND');
    expect(args).toContain('--proxy-bypass-list=<-loopback>');
    expect(args.join(' ')).not.toMatch(/--remote-debugging-port|--no-sandbox/);
    expect(existsSync(cwd)).toBe(false);
  });

  it('says what to do about the sandbox, does not switch it off, and does not try again at once', async () => {
    const { browser, errors } = browserWith(
      `console.error('[1:1:FATAL:zygote_host_impl_linux.cc(128)] No usable sandbox! Update your kernel'); process.exit(1);`,
    );
    await expect(visit(browser)).rejects.toThrow(BrowserUnavailable);
    await expect(visit(browser)).rejects.toThrow(BrowserUnavailable);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('POPBELL_CHROME_NO_SANDBOX=1');
    expect([browser.state(), browser.isUsable()]).toEqual(['failed', false]);
    expect(profiles()).toEqual([]);
  });

  it('clears away what a killed server left, and starts even when something cannot be deleted', async () => {
    // No process has this number: Linux ends at 4194304, others earlier.
    const [old, locked] = ['old', 'locked'].map((name) => join(tmpdir(), `popbell-browser-99999999-${name}`));
    for (const dir of [old!, locked!]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'file'), '');
    }
    chmodSync(locked!, 0o500);
    cleanup.push(() => {
      // Root may delete it all the same.
      if (existsSync(locked!)) chmodSync(locked!, 0o700);
      rmSync(locked!, { recursive: true, force: true });
    });
    const { browser, errors } = browserWith("console.error('out of luck'); process.exit(1);");
    await expect(visit(browser)).rejects.toThrow(BrowserUnavailable);
    expect(errors).toEqual(['The browser did not start: out of luck']);
    expect(existsSync(old!)).toBe(false);
  });

  it('ends a program that never answers, with everything it has started', async () => {
    const record = join(tmpdir(), `popbell-fake-pid-${process.pid}`);
    cleanup.push(() => rmSync(record, { force: true }));
    const { browser, errors } = browserWith(
      `const { pid } = require('node:child_process').spawn('sleep', ['60'], { stdio: 'ignore' });
       fs.writeFileSync(${JSON.stringify(record)}, String(pid));
       setInterval(() => {}, 1000);`,
      // On a busy machine it takes the program more than a second to get as far as the child.
      { startMs: 5000 },
    );
    await expect(visit(browser)).rejects.toThrow(BrowserUnavailable);
    expect(errors[0]).toContain('did not answer');
    const child = Number(readFileSync(record, 'utf8'));
    await until(() => !isAlive(child), 'the child to end');
    expect(profiles()).toEqual([]);
  });

  it('stops at once when the server stops, without blaming the browser', async () => {
    const { browser, errors } = browserWith('setInterval(() => {}, 1000);');
    const result = visit(browser).catch((err) => err);
    await until(() => profiles().length === 1, 'the start');
    await browser.close();
    expect(await result).toBeInstanceOf(BrowserUnavailable);
    expect(errors).toEqual([]);
    expect(profiles()).toEqual([]);
  });

  it('survives a program that dies in the middle of a page', async () => {
    const { browser, errors } = browserWith(`
      commands(({ id, method }) => {
        if (method === 'Target.createBrowserContext') process.exit(1);
        answer(id, { userAgent: 'HeadlessChrome/1' });
      });`);
    await expect(visit(browser)).rejects.toThrow(/crashed|ended/);
    // The program itself is fine, so the next page may use it.
    expect([browser.state(), errors]).toEqual(['ready', []]);
    expect(profiles()).toEqual([]);
  });

  it('has cleaned up after a crash before the next page gets its turn', async () => {
    // The child keeps the pipes open, so the end of the program is known before the page fails.
    const { browser } = browserWith(`
      commands(({ id, method }) => {
        if (method === 'Target.createBrowserContext') {
          require('node:child_process').spawn('sleep', ['60'], { stdio: ['ignore', 'ignore', 'ignore', 3, 4] });
          process.exit(1);
        }
        answer(id, { userAgent: 'HeadlessChrome/1' });
      });`);
    await expect(visit(browser)).rejects.toThrow(/crashed|ended/);
    expect(profiles()).toEqual([]);
  });

  it('gives up on a page when the visit is cancelled, and skips one that still waits', async () => {
    const { browser } = browserWith(`
      commands(({ id, method }) => {
        if (method !== 'Target.createBrowserContext') answer(id, { userAgent: 'HeadlessChrome/1' });
      });`);
    const first = new AbortController();
    const second = new AbortController();
    const results = Promise.all(
      [visit(browser, first.signal), visit(browser, second.signal)].map((p) => p.catch(String)),
    );
    await until(() => profiles().length === 1, 'the start');
    second.abort();
    first.abort();
    for (const result of await results) expect(result).toMatch(/cancelled|abort/i);
    expect(profiles()).toEqual([]);
  });
});

function isAlive(pid: number): boolean {
  try {
    // A process that has ended but was not collected yet still has a number.
    process.kill(pid, 0);
    return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8'));
  } catch {
    return false;
  }
}
