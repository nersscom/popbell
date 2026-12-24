import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  api,
  onRefused,
  onSessionExpired,
  PAGES_TO_READ,
  RequestError,
  setCsrf,
} from '../../../src/admin/lib/api.ts';

interface Call {
  method: string;
  path: string;
  csrf: string | null;
  body: unknown;
}

let calls: Call[];
let answers: (() => Response)[];

const json = (status: number, body: unknown) => () => Response.json(body, { status });
const failure = (status: number, code: string) =>
  json(status, { error: { code, message: 'English detail' } });

beforeEach(() => {
  calls = [];
  answers = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({
      method: init.method!,
      path: url,
      csrf: new Headers(init.headers).get('X-Popbell-CSRF'),
      body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body,
    });
    return answers.shift()!();
  });
  setCsrf('first');
  onSessionExpired(async () => {
    throw new Error('unexpected login prompt');
  });
  onRefused(() => true);
});
afterEach(() => vi.unstubAllGlobals());

describe('admin requests', () => {
  it('sends the CSRF token with changes only', async () => {
    answers = [json(200, []), json(200, { ok: true })];
    await api.sites();
    await api.deleteSite('s1');
    expect(calls.map((c) => [c.method, c.csrf])).toEqual([
      ['GET', null],
      ['DELETE', 'first'],
    ]);
  });

  it('reads as many pages of a new website as the dialog offers later', async () => {
    answers = [json(200, {}), json(200, {})];
    await api.crawl('s1');
    await api.crawl('s1', { maxPages: 20 });
    expect(calls.map((c) => c.body)).toEqual([{ maxPages: PAGES_TO_READ }, { maxPages: 20 }]);
  });

  it('waits for a new login and then repeats the change with what was typed', async () => {
    const login = vi.fn(async () => setCsrf('second'));
    onSessionExpired(login);
    answers = [failure(401, 'unauthorized'), json(200, { state: 'login' }), json(201, { id: 'd1' })];
    await api.addText('s1', 'Title', 'Long text');
    expect(login).toHaveBeenCalledOnce();
    expect(calls.at(-1)).toMatchObject({ csrf: 'second', body: { title: 'Title', content: 'Long text' } });
  });

  it('fetches a new CSRF token when another tab has signed in again', async () => {
    answers = [
      failure(403, 'unauthorized'),
      json(200, { state: 'ready', csrf: 'fresh' }),
      json(200, { ok: true }),
    ];
    await api.deleteFaq('f1');
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE', csrf: 'fresh' });
  });

  it('tells the login dialog whether a name is needed', async () => {
    const login = vi.fn(async () => setCsrf('second'));
    onSessionExpired(login);
    answers = [failure(401, 'unauthorized'), json(200, { state: 'login', needsLogin: true }), json(200, [])];
    await api.sites();
    expect(login).toHaveBeenCalledWith({ state: 'login', needsLogin: true });
  });

  it('does not repeat what the role no longer allows, and reports the new role', async () => {
    const seen = vi.fn(() => true);
    onRefused(seen);
    const now = { state: 'ready', csrf: 'first', user: { id: 'u1', role: 'agent' } };
    answers = [failure(403, 'unauthorized'), json(200, now)];
    await expect(api.deleteFaq('f1')).rejects.toMatchObject({ status: 403 });
    expect(seen).toHaveBeenCalledWith(now);
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(1);
  });

  it('never sends a change again in the name of someone else', async () => {
    onRefused(() => false);
    answers = [failure(403, 'unauthorized'), json(200, { state: 'ready', csrf: 'of another person' })];
    await expect(api.deleteFaq('f1')).rejects.toMatchObject({ status: 403 });
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(1);
  });

  it('takes a wrong invitation code as an answer, not as an expired session', async () => {
    answers = [failure(404, 'not_found')];
    await expect(api.join('used', 'a new password')).rejects.toMatchObject({ code: 'not_found' });
    expect(calls).toHaveLength(1);
  });

  it('does not repeat a request whose password was wrong', async () => {
    answers = [failure(401, 'unauthorized'), json(200, { state: 'ready', csrf: 'first' })];
    await expect(api.changePassword('wrong', 'a new password')).rejects.toMatchObject({
      code: 'unauthorized',
    });
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);

    answers = [failure(401, 'unauthorized')];
    await expect(api.login('wrong')).rejects.toBeInstanceOf(RequestError);
  });

  it('turns broken answers and a lost connection into errors it can describe', async () => {
    answers = [() => new Response('<h1>Bad gateway</h1>', { status: 502 })];
    await expect(api.sites()).rejects.toMatchObject({ code: 'internal', status: 502 });
    answers = [
      () => {
        throw new TypeError('fetch failed');
      },
    ];
    await expect(api.sites()).rejects.toMatchObject({ code: 'network' });
  });

  it('keeps ids and search text inside their part of the URL', async () => {
    answers = [json(200, { items: [], total: 0 }), json(200, { ok: true })];
    await api.documents('s1', { q: 'a&limit=9 b', limit: 50 });
    await api.deleteFaq('../sites/s1');
    expect(new URL(calls[0]!.path, 'http://x').searchParams.get('q')).toBe('a&limit=9 b');
    expect(calls[1]!.path).toBe('/admin/api/faqs/..%2Fsites%2Fs1');
  });
});
