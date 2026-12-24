import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readIdentity } from '../../../src/server/security/identity.ts';
import type { AdminConversation, IdentitySecret, Page } from '../../../src/shared/api.ts';
import { httpError } from '../core/helpers.ts';
import { inSeconds, sign, start, type World } from './world.ts';

const SECRET = 'a'.repeat(64);
const claims = (over: object = {}) => ({ sub: 'user-1', name: '林晓雨', exp: inSeconds(600), ...over });

describe('the signed identity', () => {
  it('names the user', () => {
    expect(readIdentity(sign(claims(), SECRET), SECRET)).toEqual({ id: 'user-1', name: '林晓雨' });
    // Many shops number their customers.
    expect(readIdentity(sign(claims({ sub: 4711, name: undefined }), SECRET), SECRET)).toEqual({
      id: '4711',
      name: '',
    });
    const long = readIdentity(sign(claims({ name: ` a\u0000\n b${'长'.repeat(200)}` }), SECRET), SECRET);
    expect(long.name).toBe(`a b${'长'.repeat(77)}`);
  });

  it.each([
    ['another secret', sign(claims(), 'b'.repeat(64)), /signature/],
    ['no signature', sign(claims(), SECRET).replace(/[^.]+$/, ''), /signature/],
    ['alg none', sign(claims(), SECRET, { alg: 'none' }).replace(/[^.]+$/, ''), /HS256/],
    ['alg HS512', sign(claims(), SECRET, { alg: 'HS512' }), /HS256/],
    ['alg in small letters', sign(claims(), SECRET, { alg: 'hs256' }), /HS256/],
    ['critical extensions', sign(claims(), SECRET, { alg: 'HS256', crit: ['b64'], b64: false }), /HS256/],
    ['no expiry', sign(claims({ exp: undefined }), SECRET), /exp is missing/],
    ['an expiry as text', sign(claims({ exp: '9999999999' }), SECRET), /exp is missing/],
    ['an old one', sign(claims({ exp: inSeconds(-1) }), SECRET), /expired/],
    ['one for a week', sign(claims({ exp: inSeconds(7 * 86_400) }), SECRET), /24 hours/],
    ['milliseconds', sign(claims({ exp: Date.now() + 600_000 }), SECRET), /in seconds/],
    ['one for later', sign(claims({ nbf: inSeconds(3600) }), SECRET), /not valid yet/],
    ['no user', sign(claims({ sub: undefined }), SECRET), /sub/],
    ['an empty user', sign(claims({ sub: ' ' }), SECRET), /sub/],
    ['a user that is an object', sign(claims({ sub: { id: 1 } }), SECRET), /sub/],
    ['a long user', sign(claims({ sub: 'x'.repeat(129) }), SECRET), /sub/],
    ['a list', sign([1], SECRET), /exp/],
    ['null', sign(null, SECRET), /read/],
    ['too much', sign(claims({ more: 'x'.repeat(5000) }), SECRET), /longer/],
    ['no JWT', 'hello', /JWT/],
    ['a number', 5, /missing/],
  ])('refuses %s', (_name, jwt, reason) => {
    const err = httpError(() => readIdentity(jwt, SECRET));
    expect([err.status, err.code]).toEqual([401, 'unauthorized']);
    expect(err.message).toMatch(reason);
  });

  it('allows for clocks that are five minutes apart', () => {
    expect(readIdentity(sign(claims({ exp: inSeconds(86_400 + 290) }), SECRET), SECRET).id).toBe('user-1');
  });
});

describe('signed-in visitors', () => {
  let world: World;
  let secret: string;
  let owner: Awaited<ReturnType<World['owner']>>;
  beforeEach(async () => {
    world = await start();
    owner = await world.owner();
    ({ secret } = await owner.ok<IdentitySecret>('GET', `sites/${world.site.id}/identity`));
  });
  afterEach(() => world.stop());

  const identify = (token: string, over?: object) =>
    world.call('identify', { token, identity: sign(claims(over), secret) });
  const signIn = async (token: string, over?: object): Promise<string> =>
    (await identify(token, over)).body.token;
  /** What the widget shows with this token, or null when it has to start anew. */
  const history = async (token: string) => {
    const { body } = await world.call('boot', { site: world.site.id, page: {}, token });
    return body.session?.messages.map((message: { text: string }) => message.text) ?? null;
  };

  it('keeps the conversation of someone who signs in, and tells the team', async () => {
    const guest = await world.visit();
    await world.ask(guest, '几天内可以退货');
    const token = await signIn(guest);
    expect(await history(token)).toEqual(['几天内可以退货', '7 天内可以退货 [1]。']);
    expect(world.sessionOf(token)).toMatchObject({ user_id: 'user-1', user_name: '林晓雨' });
    const { items } = await owner.ok<Page<AdminConversation>>('GET', `sites/${world.site.id}/conversations`);
    expect(items[0]).toMatchObject({ channel: 'web', user: { id: 'user-1', name: '林晓雨' } });
    const found = await owner.ok<Page<AdminConversation>>(
      'GET',
      `sites/${world.site.id}/conversations?q=${encodeURIComponent('林晓')}`,
    );
    expect(found.items).toHaveLength(1);
  });

  it('refuses the identity of a link for a conversation that has begun without one', async () => {
    const byLink = (token: string, over?: object) =>
      world.call('identify', { token, identity: sign(claims(over), secret), fromLink: true });
    const guest = await world.visit();
    await world.ask(guest, '几天内可以退货');
    expect((await byLink(guest)).status).toBe(401);
    expect(world.sessionOf(guest)).toMatchObject({ user_id: null });
    expect(await history(guest)).toHaveLength(2);

    // A new conversation can be theirs, and stays so when the link is opened again.
    const { status, body } = await byLink(await world.visit());
    expect(status).toBe(200);
    await world.ask(body.token, '我的订单到哪了');
    const again = await byLink(body.token);
    expect(again.status).toBe(200);
    expect(await history(again.body.token)).toHaveLength(2);
  });

  it('makes every token from before worthless, so that nobody can plant one', async () => {
    const planted = await world.visit();
    const victim = await signIn(planted);
    expect(victim).not.toBe(planted);
    await world.ask(victim, '我的订单到哪了');
    expect(await history(planted)).toBeNull();
    expect((await world.ask(planted, '你好')).status).toBe(401);
    expect((await identify(planted)).status).toBe(401);
    expect(await history(victim)).toHaveLength(2);
  });

  it('never hands a conversation on to another user', async () => {
    const first = await signIn(await world.visit());
    await world.ask(first, '我的订单到哪了');
    const second = await signIn(first, { sub: 'user-2', name: '' });
    expect(await history(second)).toEqual([]);
    expect(world.sessionOf(second)).toMatchObject({ user_id: 'user-2', user_name: '' });
    expect(world.sessionOf(first)).toMatchObject({ user_id: 'user-1' });
    // Asking again does not pile up conversations.
    expect((await signIn(first, { sub: 'user-2' })).split('.')[0]).toBe(second.split('.')[0]);
    expect(await history(first)).toHaveLength(2);
  });

  it('goes on with the latest conversation on another device', async () => {
    const phone = await signIn(await world.visit());
    await world.ask(phone, '几天内可以退货');
    const laptop = await signIn(await world.visit());
    expect(await history(laptop)).toEqual(['几天内可以退货', '7 天内可以退货 [1]。']);

    // What was already asked here stays in front.
    const tablet = await world.visit();
    await world.ask(tablet, '怎么付款');
    expect(await history(await signIn(tablet))).toEqual(['怎么付款', '7 天内可以退货 [1]。']);
  });

  it('starts afresh after a week', async () => {
    const old = await signIn(await world.visit());
    await world.ask(old, '几天内可以退货');
    world.db.prepare('UPDATE sessions SET last_active_at = ?').run(Date.now() - 8 * 86_400_000);
    expect(await history(await signIn(await world.visit()))).toEqual([]);
  });

  it('keeps a blocked user out everywhere', async () => {
    const token = await signIn(await world.visit());
    await world.ask(token, '几天内可以退货');
    const id = String(world.sessionOf(token).id);
    await owner.ok('PATCH', `conversations/${id}`, { blocked: true });
    for (const guest of [await world.visit(), token]) {
      const { status } = await world.ask(await signIn(guest), '在吗');
      expect(status).toBe(429);
    }
    const busy = await world.visit();
    await world.ask(busy, '怎么付款');
    expect((await world.ask(await signIn(busy), '在吗')).status).toBe(429);

    await owner.ok('PATCH', `conversations/${id}`, { blocked: false });
    expect((await world.ask(await signIn(await world.visit()), '在吗')).status).toBe(200);
  });

  it('does not let a blocked user delete the block with the conversation', async () => {
    const token = await signIn(await world.visit());
    await world.ask(token, '几天内可以退货');
    const id = String(world.sessionOf(token).id);
    await owner.ok('PATCH', `conversations/${id}`, { blocked: true });
    expect((await world.call('reset', { token })).status).toBe(429);
    expect((await world.ask(await signIn(await world.visit()), '在吗')).status).toBe(429);
    // Staff still find the conversation, and with it the way to lift the block.
    await owner.ok('PATCH', `conversations/${id}`, { blocked: false });
    expect((await world.call('reset', { token })).status).toBe(200);
  });

  it('does not unblock a conversation by signing in', async () => {
    const guest = await world.visit();
    await world.ask(guest, '几天内可以退货');
    await owner.ok('PATCH', `conversations/${world.sessionOf(guest).id}`, { blocked: true });
    expect((await world.ask(await signIn(guest), '在吗')).status).toBe(429);
  });

  it('takes only what this site has signed', async () => {
    const token = await world.visit();
    const other = world.sites.create({ name: '另一家', baseUrl: 'https://other.example.com' });
    const { secret: foreign } = await owner.ok<IdentitySecret>('GET', `sites/${other.id}/identity`);
    expect(foreign).not.toBe(secret);
    const { status, body } = await world.call('identify', { token, identity: sign(claims(), foreign) });
    expect([status, body.error.code]).toEqual([401, 'unauthorized']);
    expect(world.sessionOf(token).user_id).toBeNull();
    // Unlike a token that has ended, which the widget answers with a new conversation.
    expect(
      (await world.call('identify', { token: 'x', identity: sign(claims(), secret) })).body.error.code,
    ).toBe('invalid_token');
  });

  it('changes the secret on request, and writes down who has seen it', async () => {
    const token = await world.visit();
    const next = await owner.ok<IdentitySecret>('POST', `sites/${world.site.id}/identity/rotate`);
    expect(next.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(next.secret).not.toBe(secret);
    expect((await identify(token)).status).toBe(401);
    secret = next.secret;
    expect((await identify(token)).status).toBe(200);
    const audit = await owner.ok<Page<{ action: string }>>('GET', 'audit?limit=50');
    const actions = audit.items.map(({ action }) => action);
    expect(actions).toEqual(expect.arrayContaining(['identity.view', 'identity.rotate']));
    expect(JSON.stringify(audit)).not.toContain(secret);
  });
});
