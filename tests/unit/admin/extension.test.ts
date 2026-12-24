import './browser.ts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ConsoleExtension } from '../../../src/admin/lib/extension.ts';
import type { AdminMe, ReplyCheck } from '../../../src/shared/api.ts';
import { message } from './live-fakes.ts';

const ME: AdminMe = {
  ...{ state: 'ready', version: '0', demo: false },
  user: { id: 'u', login: 'li', name: 'Li', role: 'owner' },
};
const WITH = { ...ME, extension: { name: 'x', active: true } };

/** Each test starts like a page that was just opened. */
async function open(me: AdminMe) {
  const [places, store, talk, sections] = await Promise.all([
    import('../../../src/admin/lib/extension.ts'),
    import('../../../src/admin/lib/store.ts'),
    import('../../../src/admin/lib/talk.ts'),
    import('../../../src/admin/lib/sections.ts'),
  ]);
  store.setMe(me);
  return { ...places, ...store, ...talk, ...sections };
}
beforeEach(() => vi.resetModules());
afterEach(() => vi.restoreAllMocks());

it('asks for no script when the server has no add-on', async () => {
  const page = await open(ME);
  const fetch = vi.fn();
  await page.loadExtension(fetch);
  expect(fetch).not.toHaveBeenCalled();
  expect(page.extension.value).toEqual({});
});

it('loads the script once, and shows nothing of it to whoever signs in to a server without it', async () => {
  const page = await open(WITH);
  const places: ConsoleExtension = { gap: () => null };
  const fetch = vi.fn(async () => ({ default: places }));
  await Promise.all([page.loadExtension(fetch), page.loadExtension(fetch)]);
  expect(fetch).toHaveBeenCalledOnce();
  expect(page.extension.value).toBe(places);
  page.setMe(ME);
  expect(page.extension.value).toEqual({});
});

it('goes on without a script that does not load', async () => {
  const page = await open(WITH);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  await page.loadExtension(() => Promise.reject(new Error('404')));
  expect(page.extensionFailed.value).toBe(true);
  expect(page.extension.value).toEqual({});
  expect(warn).toHaveBeenCalledOnce();
});

it('finds the settings of an add-on in both languages', async () => {
  const { findSections } = await open(WITH);
  const place = {
    ...{ id: 'extra', title: { zh: '附加', en: 'Extra' }, labels: { zh: ['开关'], en: ['Turn it on'] } },
    view: () => null,
  };
  expect(findSections('附加', 'en', place)).toEqual([{ page: 'settings', rest: ['extra'], title: 'Extra' }]);
  expect(findSections('turn it', 'zh', place)).toMatchObject([{ title: '附加', label: '开关' }]);
  expect(findSections('附加', 'en')).toEqual([]);
});

it('holds a reply until the person has decided, and what was written after it as well', async () => {
  const page = await open(WITH);
  await page.loadExtension(async () => ({
    default: { reply: () => null },
  }));
  const reply: ReplyCheck = { state: 'confirm', translation: 'Preis', back: 'price', faults: [] };
  const sent: { text: string; confirmed?: string }[] = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (!path.endsWith('/messages')) return Response.json({});
    const body = JSON.parse(String(init.body));
    sent.push(body);
    if (body.text === 'price' && !body.confirmed)
      return Response.json({ error: { code: 'conflict', message: '', reply } }, { status: 409 });
    return Response.json({ message: message({ role: 'assistant', mode: 'human', text: body.text }) });
  });
  const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
  const write = (text: string) => {
    page.type('c', text);
    return page.send('c');
  };
  const held = () => page.outbox.value.get('c')?.find((entry) => entry.held)?.held;

  write('price');
  const last = write('bye');
  await settled();
  expect(sent.map(({ text }) => text)).toEqual(['price']);
  expect(held()?.check).toEqual(reply);
  held()!.decide({ confirmed: 'Preis!' });
  await last;
  expect(sent.map(({ text, confirmed }) => [text, confirmed])).toEqual([
    ['price', undefined],
    ['price', 'Preis!'],
    ['bye', undefined],
  ]);
  expect(page.outbox.value.get('c')).toEqual([]);

  const second = write('price');
  await settled();
  held()!.decide(null);
  await second;
  expect(page.draftOf('c').text).toBe('price');
  expect(page.outbox.value.get('c')).toEqual([]);
});

it('says that nothing was sent when somebody has to decide and the script is missing', async () => {
  const page = await open(WITH);
  const reply: ReplyCheck = { state: 'failed', faults: ['limit'] };
  vi.stubGlobal('fetch', async () =>
    Response.json({ error: { code: 'conflict', message: '', reply } }, { status: 409 }),
  );
  page.type('c', 'price');
  await page.send('c');
  expect(page.outbox.value.get('c')).toMatchObject([{ text: 'price', failed: true }]);
});

it('gives a translation its place in a message that is there already, and keeps it', async () => {
  const { mergeMessages } = await open(WITH);
  const said = message({ role: 'user', text: 'How much?' });
  const translation = { lang: 'zh-Hans', text: '多少钱？', state: 'ok' as const };
  const after = mergeMessages([said], [{ ...said, translation }]);
  expect(after).toEqual([{ ...said, translation }]);
  expect(mergeMessages(after, [said])).toEqual(after);
});
