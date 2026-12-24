import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { type Client, RequestError } from '../../../src/widget/client.ts';
import { createIdentity } from '../../../src/widget/identity.ts';
import { createSession } from '../../../src/widget/session.ts';
import type { Store } from '../../../src/widget/storage.ts';

const jwt = (sub: string, name = '') =>
  `h.${Buffer.from(JSON.stringify({ sub, name })).toString('base64url')}.s`;

/** Gives out tokens such as "guest-1" and "user-1@2", where 2 counts the tokens. */
function server() {
  let count = 0;
  const calls: { path: string; body: { token?: string; identity?: string } }[] = [];
  const answers: (Error | Promise<unknown>)[] = [];
  /** The request that the answers are for. */
  let held = 'identify';
  const client = {
    async post(path: string, body: { identity?: string }) {
      calls.push({ path, body });
      count++;
      const next = path === held && answers.shift();
      if (next instanceof Error) throw next;
      await next;
      if (path === 'session') return { token: `guest-${count}` };
      const claims = JSON.parse(Buffer.from(body.identity!.split('.')[1]!, 'base64url').toString());
      return { token: `${claims.sub}@${count}` };
    },
  } as unknown as Client;
  return {
    client,
    calls,
    answers,
    hold: (path: string) => {
      held = path;
    },
    paths: () => calls.map(({ path }) => path),
  };
}

function browser() {
  const values = new Map<string, string>();
  const store: Store = {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => void (value === null ? values.delete(key) : values.set(key, value)),
  };
  return { values, store };
}

/** One page of the website. Several share a browser. */
function open(world = server(), { store, values } = browser()) {
  const { client } = world;
  const prefix = 'popbell:shop:';
  const describePage = () => ({ page: { url: 'https://a.com/', title: 'A' }, lang: 'zh' as const });
  const session = createSession({
    client,
    store,
    prefix,
    site: () => 'shop',
    describe: describePage,
    onToken() {},
  });
  const forget = vi.fn(() => session.set(null));
  const bound = vi.fn();
  const refused = vi.fn();
  const identity = createIdentity({ client, session, store, prefix, forget, bound, refused });
  return {
    ...world,
    store,
    values,
    session,
    forget,
    bound,
    refused,
    identity,
    next: () => open(world, { store, values }),
  };
}

// Newer versions of Node have Web Locks, but unlike a browser no `origin`. Without locks it is the same in all of them.
beforeAll(() => void vi.stubGlobal('navigator', {}));
afterEach(() => vi.restoreAllMocks());

describe('an identity from the address, which anybody can make up a link with', () => {
  const FROM_ADDRESS = false;

  it('is over when another tab starts a new conversation, unlike one from the website', async () => {
    const link = open();
    link.identity.set(jwt('mallory'), FROM_ADDRESS);
    link.identity.putAway(false);
    expect(link.identity.owner).toBeNull();
    const site = open();
    site.identity.set(jwt('user-1'));
    site.identity.putAway(false);
    expect(site.identity.owner).not.toBeNull();
    site.identity.putAway(true);
    expect(site.identity.owner).toBeNull();
  });

  it('tells the server where it comes from, which has the last word', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const link = open();
    link.identity.set(jwt('mallory'), FROM_ADDRESS);
    // Another tab has begun a conversation without signing in.
    link.next().session.set('guest-0');
    link.session.refresh();
    link.answers.push(new RequestError('unauthorized', 'It has begun without it'));
    await link.identity.settle();
    expect(link.calls).toEqual([
      { path: 'identify', body: { token: 'guest-0', identity: jwt('mallory'), fromLink: true } },
    ]);
    expect(link.identity.owner).toBeNull();
    expect(link.session.token).toBe('guest-0');

    const site = open();
    site.identity.set(jwt('user-1'));
    await site.identity.settle(true);
    expect(site.calls.at(-1)!.body).not.toHaveProperty('fromLink');
  });

  it('does not take over what was said without signing in, unlike one from the website', async () => {
    const guest = open();
    const said = await guest.session.ensure();
    const site = guest.next();
    site.identity.set(jwt('user-1'));
    await site.identity.settle(true);
    expect(site.calls.at(-1)).toMatchObject({ path: 'identify', body: { token: said } });

    const visitor = open();
    const secret = await visitor.session.ensure();
    const link = visitor.next();
    link.identity.set(jwt('mallory'), FROM_ADDRESS);
    expect(link.forget).toHaveBeenCalledOnce();
    await link.identity.settle(true);
    expect(link.paths()).toEqual(['session', 'session', 'identify']);
    expect(link.calls.at(-1)!.body.token).not.toBe(secret);
    expect(link.session.token).toMatch(/^mallory@/);
  });

  it('keeps the conversation of the user when their link is opened again or renewed', async () => {
    const first = open();
    first.identity.set(jwt('user-1'), FROM_ADDRESS);
    await first.identity.settle(true);
    const { token } = first.session;
    first.forget.mockClear();
    first.identity.set(jwt('user-1'), FROM_ADDRESS);
    const again = first.next();
    // The name has nothing to do with whose conversation it is.
    again.identity.set(jwt('user-1', '林晓雨'), FROM_ADDRESS);
    expect(first.forget).not.toHaveBeenCalled();
    expect(again.forget).not.toHaveBeenCalled();
    expect(again.session.token).toBe(token);
    expect(again.identity.owner).toBeTruthy();
  });

  it('forgets what was said after the user had started over without the server knowing them', async () => {
    const first = open();
    first.identity.set(jwt('mallory'), FROM_ADDRESS);
    await first.identity.settle(true);
    // Loaded again, the page does not have the identity any more.
    const reloaded = first.next();
    reloaded.identity.startOver();
    reloaded.session.set(null);
    await reloaded.session.ensure();
    expect(reloaded.identity.owner).toBe(null);
    const again = reloaded.next();
    again.identity.set(jwt('mallory'), FROM_ADDRESS);
    expect(again.forget).toHaveBeenCalledOnce();
  });

  it('forgets what was said after the server had refused the identity', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const page = open();
    page.answers.push(new RequestError('unauthorized'));
    page.identity.set(jwt('mallory'), FROM_ADDRESS);
    await page.identity.settle(true);
    expect(page.refused).toHaveBeenCalledOnce();
    expect(page.identity.owner).toBe(null);
    page.forget.mockClear();
    page.identity.set(jwt('mallory'), FROM_ADDRESS);
    expect(page.forget).toHaveBeenCalledOnce();
  });

  it('has a name that can be shown, whatever is in it', () => {
    const { identity } = open();
    identity.set(jwt('user-1', '  林晓雨\n\u202e<b>x</b> '));
    expect(identity.name).toBe('林晓雨 <b>x</b>');
    identity.set(jwt('user-1', '🙂'.repeat(200)));
    expect(identity.name).toBe(`${'🙂'.repeat(40)}…`);
    identity.set(`h.${Buffer.from('{"sub":"user-1","name":{"a":1}}').toString('base64url')}.s`);
    expect(identity.name).toBe('');
    identity.set(null);
    expect(identity.name).toBe('');
  });
});

describe('the identity of a visitor', () => {
  it('waits for a conversation, unless one is wanted now', async () => {
    const page = open();
    page.identity.set(jwt('user-1'));
    await page.identity.settle();
    expect(page.calls).toEqual([]);
    await page.identity.settle(true);
    expect(page.paths()).toEqual(['session', 'identify']);
    expect(page.session.token).toBe('user-1@2');
    expect(page.bound).toHaveBeenCalledOnce();
  });

  it('is sent once, and again when something about it has changed', async () => {
    const first = open();
    first.identity.set(jwt('user-1'));
    await first.identity.settle(true);
    const second = first.next();
    second.identity.set(jwt('user-1'));
    await second.identity.settle(true);
    expect(second.paths()).toEqual(['session', 'identify']);
    second.identity.set(jwt('user-1', '林晓雨'));
    await second.identity.settle();
    expect(second.paths()).toEqual(['session', 'identify', 'identify']);
    expect(second.forget).not.toHaveBeenCalled();
    // Storage does not say who it is.
    expect(JSON.stringify([...second.values].filter(([key]) => key.endsWith('user')))).not.toContain(
      'user-1',
    );
  });

  it('keeps the conversation of a guest who signs in', async () => {
    const page = open();
    const guest = await page.session.ensure();
    page.identity.set(jwt('user-1'));
    await page.identity.settle();
    expect(page.forget).not.toHaveBeenCalled();
    expect(page.calls.at(-1)!.body.token).toBe(guest);
  });

  it('puts the conversation away when the user signs out, or is another one', async () => {
    const page = open();
    page.identity.set(jwt('user-1'));
    await page.identity.settle(true);
    page.identity.set(jwt('user-2'));
    expect(page.forget).toHaveBeenCalledOnce();
    expect(page.session.token).toBeNull();
    await page.identity.settle(true);
    expect(page.session.token).toBe('user-2@4');
    const next = page.next();
    next.identity.set(null);
    expect(next.forget).toHaveBeenCalledOnce();
    expect(next.session.token).toBeNull();
  });

  it('leaves guests alone when a page says that nobody is signed in', async () => {
    const page = open();
    await page.session.ensure();
    page.identity.set(null);
    await page.identity.settle(true);
    expect(page.forget).not.toHaveBeenCalled();
    expect(page.session.token).toBe('guest-1');
  });

  it('does not bring an old conversation back after "start over"', async () => {
    const page = open();
    page.identity.set(jwt('user-1'));
    await page.identity.settle(true);
    page.identity.startOver();
    page.session.set(null);
    const next = page.next();
    next.identity.set(jwt('user-1'));
    await next.identity.settle(true);
    expect(next.session.token).toBeNull();
    // Once something was said, it belongs to the user.
    await next.session.ensure();
    await next.identity.settle();
    expect(next.session.token).toMatch(/^user-1@/);
  });

  it('lets questions wait for the new token', async () => {
    const page = open();
    let answer = () => {};
    page.answers.push(new Promise<void>((resolve) => (answer = resolve)));
    page.identity.set(jwt('user-1'));
    const settled = page.identity.settle(true);
    await vi.waitFor(() => expect(page.paths()).toContain('identify'));
    const token = page.session.ensure();
    answer();
    expect(await token).toBe('user-1@2');
    await settled;
  });

  it('drops an answer that comes after signing out', async () => {
    const page = open();
    let answer = () => {};
    page.answers.push(new Promise<void>((resolve) => (answer = resolve)));
    await page.session.ensure();
    page.identity.set(jwt('user-1'));
    const settled = page.identity.settle();
    await vi.waitFor(() => expect(page.paths()).toContain('identify'));
    page.identity.set(null);
    page.session.set(null);
    answer();
    await settled;
    expect(page.session.token).toBeNull();
    expect(page.bound).not.toHaveBeenCalled();
  });

  it.each([
    ['was being created', 'session'],
    ['was being handed over', 'identify'],
  ])('puts the conversation away when the user signs out while it %s', async (_, path) => {
    const page = open();
    let answer = () => {};
    page.answers.push(new Promise<void>((resolve) => (answer = resolve)));
    page.hold(path);
    page.identity.set(jwt('user-1'));
    const settled = page.identity.settle(true);
    await vi.waitFor(() => expect(page.paths()).toContain(path));
    page.identity.set(null);
    expect(page.forget).toHaveBeenCalledOnce();
    const next = page.session.ensure();
    answer();
    await settled;
    // What the next visitor says is not said in the name of the last one.
    expect(await next).toMatch(/^guest-/);
    expect(page.session.token).toMatch(/^guest-/);
    expect(page.bound).not.toHaveBeenCalled();
  });

  it('leaves the conversation of the next user alone when it hears late that the last one has signed out', async () => {
    const first = open();
    const second = first.next();
    for (const page of [first, second]) page.identity.set(jwt('user-1'));
    await first.identity.settle(true);
    first.identity.set(jwt('user-2'));
    await first.identity.settle(true);
    second.identity.putAway(true);
    await second.identity.settle(true);
    expect(second.forget).not.toHaveBeenCalled();
    expect(second.session.refresh()).toBe('user-2@4');
  });

  it('does not bring an old conversation back after starting over while a new one was being created', async () => {
    const page = open();
    let answer = () => {};
    page.answers.push(new Promise<void>((resolve) => (answer = resolve)));
    page.hold('session');
    page.identity.set(jwt('user-1'));
    const settled = page.identity.settle(true);
    await vi.waitFor(() => expect(page.paths()).toContain('session'));
    page.identity.startOver();
    page.session.set(null);
    answer();
    await settled;
    expect(page.paths()).toEqual(['session']);
    expect(page.bound).not.toHaveBeenCalled();
  });

  it('tells the developer what is wrong, and goes on without it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const page = open();
    page.answers.push(new RequestError('unauthorized', 'The identity is not valid: it has expired'));
    page.identity.set(jwt('user-1'));
    await page.identity.settle(true);
    await page.identity.settle(true);
    expect(page.paths()).toEqual(['session', 'identify']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('expired'));
    expect(page.session.token).toBe('guest-1');
    page.identity.set('nonsense');
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('tries again later when the server cannot be reached or the conversation has ended', async () => {
    const page = open();
    page.answers.push(new RequestError('network'), new RequestError('invalid_token'));
    page.identity.set(jwt('user-1'));
    for (let i = 0; i < 3; i++) await page.identity.settle(true);
    expect(page.paths()).toEqual(['session', 'identify', 'identify', 'session', 'identify']);
    expect(page.session.token).toBe('user-1@5');
  });
});
