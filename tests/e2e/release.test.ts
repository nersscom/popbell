/**
 * What an owner gets: the release bundle, unpacked somewhere else, started with start.sh and set up through the link
 * that it prints. Needs `npm run build` first.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Browser } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { bundleFiles, tar } from '../../scripts/release.mjs';
import { docx, p } from '../unit/knowledge/fixtures/office.ts';
import { pdf } from '../unit/knowledge/fixtures/pdf.ts';
import { launchBrowser } from './browser.ts';
import { freePort } from './port.ts';

const PASSWORD = 'correct horse battery';
let place: string;
let dir: string;
let port: number;
let browser: Browser;

const start = (...args: string[]) => {
  const { POPBELL_DATA_DIR: _, ...env } = process.env;
  const run = spawnSync('./start.sh', args, {
    cwd: dir,
    env: { ...env, LC_ALL: 'C', SSH_CONNECTION: '' },
    encoding: 'utf8',
  });
  if (run.status !== 0) throw new Error(run.stdout + run.stderr);
  return run.stdout;
};
const linkIn = (text: string) => /https?:\/\/\S+/.exec(text)?.[0] ?? '';

beforeAll(async () => {
  if (!existsSync('dist/server.js')) throw new Error('Run `npm run build` first');
  place = mkdtempSync(join(tmpdir(), 'popbell-release-'));
  dir = join(place, 'popbell');
  writeFileSync(join(place, 'bundle.tar'), tar(bundleFiles()));
  execFileSync('tar', ['xf', 'bundle.tar'], { cwd: place });
  port = await freePort();
  browser = await launchBrowser();
});

afterAll(async () => {
  await browser?.close();
  if (existsSync(join(dir, '.env'))) start('stop');
  rmSync(place, { recursive: true, force: true });
});

it('brings the licenses of what it contains', () => {
  const read = (file: string) => readFileSync(join(dir, 'dist', file), 'utf8');
  expect(read('LICENSE')).toContain('Popbell');
  const notices = read('THIRD_PARTY_LICENSES.txt');
  for (const name of ['hono', '@hono/node-server', 'preact', '@preact/signals', 'unpdf']) {
    expect(notices).toMatch(new RegExp(`^${name} \\d.* \\(MIT\\)$`, 'm'));
  }
  expect(notices).toContain('Apache License');
  expect(read('public/website/fonts/OFL.txt')).toContain('SIL OPEN FONT LICENSE');
});

it('holds what its list of checksums says', () => {
  expect(
    execFileSync('sha256sum', ['--check', '--quiet', 'SHA256SUMS'], { cwd: dir, encoding: 'utf8' }),
  ).toBe('');
  expect(readdirSync(dir)).not.toContain('src');
});

it('runs with nothing but Node, and the printed link sets the password', async () => {
  const link = linkIn(start('--no-docker', '--port', String(port)));
  expect(link).toMatch(new RegExp(`^http://localhost:${port}/admin/#/setup/setup_[\\w-]+$`));

  const page = await browser.newPage();
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  await page.goto(link);
  await expect.poll(() => page.locator('input').count()).toBe(1);
  await page.locator('input[type=password]').fill(PASSWORD);
  await page.keyboard.press('Enter');
  await page.locator('input[placeholder="example.com"]').waitFor();
  expect(page.url()).toBe(`http://localhost:${port}/admin/#/`);
  expect(requests.length).toBeGreaterThan(2);
  expect(requests.filter((url) => url.includes('setup_'))).toEqual([]);
  await page.close();
});

it('keeps settings, data and password when it is started again', async () => {
  const env = readFileSync(join(dir, '.env'), 'utf8');
  const again = start();
  expect(linkIn(again)).toBe(`http://localhost:${port}/admin/`);
  expect(readFileSync(join(dir, '.env'), 'utf8')).toBe(env);
  // A link that is no longer good leads to the sign-in.
  const page = await browser.newPage();
  await page.goto(`${linkIn(again)}#/setup/setup_old`);
  await page.locator('input[type=password]').fill(PASSWORD);
  await page.keyboard.press('Enter');
  await page.locator('input[placeholder="example.com"]').waitFor();
  await page.close();
});

it('reads the files that are uploaded', async () => {
  const headers: Record<string, string> = { origin: `http://localhost:${port}` };
  const post = async (path: string, body: object | FormData) => {
    const isForm = body instanceof FormData;
    const res = await fetch(`http://localhost:${port}/admin/api${path}`, {
      method: 'POST',
      headers: isForm ? headers : { ...headers, 'content-type': 'application/json' },
      body: isForm ? body : JSON.stringify(body),
    });
    const answer = (await res.json()) as Record<string, string>;
    expect(answer).not.toHaveProperty('error');
    return { answer, cookies: res.headers.getSetCookie() };
  };
  const { answer: me, cookies } = await post('/login', { password: PASSWORD });
  headers.cookie = cookies.map((cookie) => cookie.split(';')[0]).join('; ');
  headers['x-popbell-csrf'] = me.csrf!;
  const { answer: site } = await post('/sites', { name: 'Shop', baseUrl: 'https://shop.example.com' });
  const files = { 'a.docx': docx(p('Returns within 7 days')), 'a.pdf': pdf('Returns within 7 days') };
  for (const [name, data] of Object.entries(files)) {
    const form = new FormData();
    form.set('file', new File([new Uint8Array(data)], name));
    const { answer } = await post(`/sites/${site.id}/files`, form);
    expect(answer.content).toContain('Returns within 7 days');
  }
});

it('makes a whole backup while it runs', () => {
  start('backup');
  const [name] = readdirSync(join(dir, 'backups'));
  const copy = join(dir, 'backups', name!);
  expect(readdirSync(copy).sort()).toEqual(['env', 'knowledge.db', 'secret']);
  expect(readFileSync(join(copy, 'secret'))).toEqual(readFileSync(join(dir, 'data/secret')));
  const db = new DatabaseSync(join(copy, 'knowledge.db'), { readOnly: true });
  expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
  expect(db.prepare('SELECT count(*) AS n FROM users').get()).toEqual({ n: 1 });
  db.close();
  expect(readdirSync(join(dir, 'data')).filter((file) => file.startsWith('.backup'))).toEqual([]);
});

it('asks for the token when the link is out of date', async () => {
  start('stop');
  rmSync(join(dir, 'data'), { recursive: true });
  const link = linkIn(start());
  const page = await browser.newPage();
  await page.goto(link.replace(/setup_.*/, 'setup_old'));
  await page.locator('input[type=password]').fill(PASSWORD);
  await page.keyboard.press('Enter');
  const token = page.locator('input:not([type=password])');
  await token.fill(link.split('/').at(-1)!);
  await page.keyboard.press('Enter');
  await page.locator('input[placeholder="example.com"]').waitFor();
  await page.close();
});
