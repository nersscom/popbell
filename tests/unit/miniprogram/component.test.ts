import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { transform } from 'esbuild';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../src/shared/api.ts';
import { type Any, type Call, frame, startPhone } from './phone.ts';

const FOLDER = 'integrations/wechat-miniprogram/popbell';
const files = readdirSync(FOLDER, { recursive: true, encoding: 'utf8' });
const read = (name: string) => readFileSync(join(FOLDER, name), 'utf8');

const config = {
  siteId: 'demo',
  siteName: '咕噜焙',
  appearance: { ...DEFAULT_SETTINGS.appearance, title: '咕噜焙助手', accent: '#c2410c' },
  handoff: { enabled: true, text: '', url: '', live: false },
  maxQuestionChars: 20,
  linkHosts: ['shop.example.com'],
  hidden: false,
  staffOnline: false,
};
const properties = { server: 'https://popbell.example.com', site: 'demo', pageTitle: 'G2 滚筒烘焙机' };
const starters = [{ kind: 'starter', text: '保修多久？' }];

let phone: ReturnType<typeof startPhone>;
let streams: Call[];
let boot: (call: Call) => void;
const settle = (ms = 100) => vi.advanceTimersByTimeAsync(ms);

const start = (info: object = {}) => {
  phone = startPhone(
    (call) => {
      if (call.enableChunked) streams.push(call);
      else if (call.path === 'boot') boot(call);
      else call.success(200, call.path === 'session' ? { token: 't1.secret' } : { ok: true });
    },
    undefined,
    info,
  );
};
const answerOf = (page: Any) => {
  const turns = page.data.groups.at(-1).turns;
  return phone.mount('answer/index', { home: page.data.home, turn: turns.at(-1).key, awake: true });
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  streams = [];
  boot = (call) => call.success(200, { config, suggestions: starters, session: null });
  start();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('on a page', () => {
  it('greets, answers and marks what the source says', async () => {
    const page = phone.mount('index', properties);
    await settle();
    expect(page.data).toMatchObject({
      button: 'bubble',
      side: 'right',
      title: '咕噜焙助手',
      now: 'G2 滚筒烘焙机',
    });
    expect(page.data.look).toContain('--pb-a:rgba(194,65,12,1)');
    page.open();
    await settle();
    expect(page.data).toMatchObject({ level: 'half', hello: { starters: ['保修多久？'] } });

    page.tapQuestion({ currentTarget: { dataset: { text: '保修多久？' } } });
    await settle();
    const answer = answerOf(page);
    expect(answer.data).toMatchObject({ stage: '正在发送问题', said: '正在发送问题' });
    const source = {
      n: 1,
      title: '保修 | 咕噜焙',
      heading: '整机',
      url: 'https://shop.example.com/w',
      snippet: '整机保修 2 年，加热管 3 年。配件另购。',
    };
    const text = '**整机保修 2 年**，加热管 3 年 [1]。见 https://shop.example.com/w 和 https://evil.example/';
    const base = { createdAt: 1, pageUrl: null, pageTitle: null };
    const user = { ...base, id: 'u1', role: 'user', text: '保修多久？', status: 'done' };
    const message = {
      ...base,
      id: 'a1',
      role: 'assistant',
      text,
      status: 'done',
      sources: [source],
      followups: ['怎么报修？'],
    };
    const [stream] = streams as [Call];
    stream.piece(
      frame({ type: 'meta', userMessage: user, messageId: 'a1' }) +
        frame({ type: 'sources', sources: [source] }),
    );
    stream.piece(frame({ type: 'delta', text }));
    await settle(3000);
    expect(answer.data.live).toBe(true);
    stream.piece(frame({ type: 'done', message }));
    await settle(500);
    page.onAnswered();

    expect(answer.data).toMatchObject({
      live: false,
      actions: { copy: true, rate: true },
      sources: [{ n: 1, title: '保修 · 整机' }],
    });
    expect(page.data.next).toEqual(['怎么报修？']);
    const { spans } = answer.data.rows[0];
    expect(spans.filter((span: Any) => span.url).map((span: Any) => span.url)).toEqual([
      'https://shop.example.com/w',
    ]);
    answer.tapSpan({ currentTarget: { dataset: { n: 1 } } });
    expect(answer.data.sources[0].parts.filter((part: Any) => part.on).map((part: Any) => part.text)).toEqual(
      ['整机保修 2 年，加热管 3 年。'],
    );
    answer.copyAnswer();
    expect(phone.shown.copied[0]).toMatch(/^整机保修 2 年，加热管 3 年。.*（内容由 AI 生成）$/);
    answer.rate({ currentTarget: { dataset: { rating: -1 } } });
    expect(answer.data.why).toBe('ask');
    expect(phone.sent('feedback')).toEqual([{ token: 't1.secret', messageId: 'a1', rating: -1 }]);
  });

  it('shows two passages of one place as one source, and opens it from either number', () => {
    const { citedSources, mergeSources } = phone.require('lib/sources');
    const place = { title: '保修', heading: '整机', url: 'https://shop.example.com/w' };
    const sources = [
      { ...place, n: 1, snippet: '整机保修 2 年。' },
      { ...place, n: 2, heading: null, snippet: '电话 400' },
      { ...place, n: 3, snippet: '加热管 3 年。' },
    ];
    const text = '两年 [1]，加热管三年 [3]。';
    const merged = mergeSources(sources, text);
    expect(citedSources(merged, text)).toEqual([
      { ...place, n: 1, snippet: '整机保修 2 年。\n加热管 3 年。' },
    ]);
    expect(merged.get(3)).toBe(merged.get(1));
    expect(citedSources(merged, '没有出处')).toEqual([]);
  });

  it('sends the view only what changed while a long answer is written', async () => {
    const page = phone.mount('index', properties);
    await settle();
    page.ask('保修多久？');
    await settle();
    const answer = answerOf(page);
    const user = { id: 'u1', role: 'user', text: '保修多久？', status: 'done', createdAt: 1 };
    streams[0]?.piece(frame({ type: 'meta', userMessage: user, messageId: 'a1' }));
    await settle(500);
    page.patches.length = 0;
    answer.patches.length = 0;
    const paragraph = '这一段有四十个字左右，说明滚筒烘焙机的预热时间和每一锅的生豆量。\n\n';
    for (let i = 0; i < 100; i++) {
      streams[0]?.piece(frame({ type: 'delta', text: paragraph }));
      await settle(30);
    }
    const sent = JSON.stringify([...page.patches, ...answer.patches]).length;
    expect(answer.patches.length).toBeLessThan(60);
    // Whole answers would be more than a hundred times the text.
    expect(sent).toBeLessThan(paragraph.length * 100 * 12);
    expect(page.patches).toEqual([]);
  });

  it('shows the same conversation on the next page, and stops drawing on the one behind it', async () => {
    const first = phone.mount('index', properties);
    await settle();
    first.ask('保修多久？');
    await settle();
    first.hidePage();
    const second = phone.mount('index', { ...properties, pageTitle: '配送说明' });
    await settle();
    expect(second.data.groups).toHaveLength(1);
    expect(second.data.groups[0].turns[0].text).toBe('保修多久？');
    first.patches.length = 0;
    second.app.ask('x');
    await settle();
    expect(first.patches).toEqual([]);
    expect(phone.sent('boot')).toHaveLength(1);
  });

  it('counts down what may still be written and refuses more', async () => {
    const page = phone.mount('index', properties);
    await settle();
    page.open();
    page.onInput({ detail: { value: '一'.repeat(21) } });
    await settle();
    expect(page.data).toMatchObject({ left: '-1', over: true, ready: false });
    page.submit();
    expect(phone.sent('ask')).toHaveLength(0);
  });

  it('takes a message when nobody can answer', async () => {
    const page = phone.mount('index', properties);
    await settle();
    page.openForm();
    page.submitForm();
    expect(page.data.formError).toBe('请填写联系方式和留言内容。');
    page.setData({ contact: ' a@gulu.example ', message: '批发价' });
    page.submitForm();
    await settle();
    expect(phone.sent('contact')).toMatchObject([
      { token: 't1.secret', contact: 'a@gulu.example', message: '批发价', page: { title: 'G2 滚筒烘焙机' } },
    ]);
    expect(page.data.sent).toBe(true);
  });
});

describe('while nothing comes', () => {
  const user = { id: 'u1', role: 'user', text: '保修多久？', status: 'done', createdAt: 1 };
  const meta = { type: 'meta', userMessage: user, messageId: 'a1' };
  const status = (stage: string) => ({ type: 'status', stage });
  const send = (...events: object[]) => streams.at(-1)!.piece(events.map(frame).join(''));
  const ask = async () => {
    const page = phone.mount('index', properties);
    await settle();
    page.ask('保修多久？');
    const answer = answerOf(page);
    await settle();
    return { page, answer };
  };

  it('says what is going on, that it takes long, and what else can be done', async () => {
    const { answer } = await ask();
    expect(answer.data.stage).toBe('正在发送问题');
    send(meta, status('searching'));
    await settle(600);
    expect(answer.data.stage).toBe('正在查找资料');
    send(status('writing'));
    await settle(600);
    expect(answer.data.stage).toBe('正在思考怎么回答');
    await settle(7000);
    expect(answer.data).toMatchObject({ stage: '这次花的时间比平时长。', leave: false });
    await settle(13_000);
    const words = '还在准备回答。你可以再等等，也可以先停止，或者给我们留言。';
    expect(answer.data).toMatchObject({ stage: words, said: words, leave: true });
    // Nothing is drawn while nothing changes.
    answer.patches.length = 0;
    await settle(10_000);
    expect(answer.patches).toEqual([]);

    send({ type: 'delta', text: '整机保修 2 年，' });
    await settle(500);
    expect(answer.data).toMatchObject({ stage: '', leave: false, stalled: false });
    await settle(3500);
    expect(answer.data).toMatchObject({ stage: '', stalled: true, said: '回答还没写完，正在继续' });
    send({ type: 'delta', text: '加热管 3 年。' });
    await settle(500);
    expect(answer.data.stalled).toBe(false);
    await settle(3000);
    expect(answer.data.stalled).toBe(true);
    send({
      type: 'done',
      message: { ...user, id: 'a1', role: 'assistant', text: '整机保修 2 年，加热管 3 年。' },
    });
    await settle(500);
    expect(answer.data).toMatchObject({ stage: '', stalled: false, said: '', live: false });
  });

  it('stops with the answer, and draws nothing while the panel is closed', async () => {
    const { page, answer } = await ask();
    send(meta, status('writing'));
    await settle(1000);
    answer.set({ awake: false });
    answer.patches.length = 0;
    await settle(9000);
    expect(answer.patches).toEqual([]);
    answer.set({ awake: true });
    expect(answer.data.stage).toBe('这次花的时间比平时长。');
    page.app.chat.stop();
    await settle();
    expect(answer.data).toMatchObject({ stage: '', said: '', live: false, actions: { stopped: true } });
    await settle(20_000);
    expect(answer.data.stage).toBe('');
  });

  it('shows that a message to a person is on its way, when that takes a while', async () => {
    const human = { stage: 'active', since: 1, agent: '小米' };
    const session = { token: 't1.secret', messages: [], activeMessageId: null, human };
    boot = (call) => call.success(200, { config, suggestions: [], session });
    const says: Call[] = [];
    phone = startPhone((call) => {
      if (call.enableChunked) streams.push(call);
      else if (call.path === 'boot') boot(call);
      else if (call.path === 'say') says.push(call);
      else call.success(200, { ok: true });
    });
    const page = phone.mount('index', properties);
    await settle();
    page.ask('周五前能到吗？');
    await settle(500);
    const message = () => page.data.groups.at(-1).turns[0];
    expect(message()).toMatchObject({ text: '周五前能到吗？', sending: false });
    await settle(1000);
    expect(message()).toMatchObject({ sending: true, note: '' });
    says[0]!.success(200, { message: { ...user, id: 'h1', text: '周五前能到吗？' } });
    await settle();
    expect(message().sending).toBe(false);
  });

  it('ends with an error', async () => {
    const { answer } = await ask();
    send(meta, { type: 'error', code: 'upstream_error', message: '' });
    await settle();
    expect(answer.data).toMatchObject({ stage: '', said: '' });
    expect(answer.data.failure).toBeTruthy();
  });
});

describe('someone who may want to buy', () => {
  const finish = async (text: string, extra: object) => {
    const page = phone.mount('index', properties);
    await settle();
    page.open();
    page.onInput({ detail: { value: text } });
    page.submit();
    await settle();
    const message = {
      id: 'm1',
      role: 'assistant',
      text: '¥2,399。',
      status: 'done',
      answered: true,
      offerContact: true,
    };
    const user = { id: 'u1', role: 'user', text, status: 'done', createdAt: 1 };
    streams[0]!.piece(frame({ type: 'meta', userMessage: user, messageId: 'm1' }));
    streams[0]!.piece(frame({ type: 'done', message, ...extra }));
    const answer = answerOf(page);
    await settle(3000);
    return answer;
  };

  it('is asked for a contact below the answer, once', async () => {
    const answer = await finish('G2 多少钱', {});
    expect(answer.data).toMatchObject({ lead: { value: '', sent: '' }, offer: null });
    answer.onLeadInput({ detail: { value: 'ok' } });
    await answer.sendLead();
    expect(answer.data.lead).toMatchObject({ value: 'ok', error: expect.stringContaining('看起来不像') });
    expect(phone.sent('contact')).toHaveLength(0);
    answer.onLeadInput({ detail: { value: ' roast_lover ' } });
    void answer.sendLead();
    void answer.sendLead();
    await settle();
    expect(phone.sent('contact')).toMatchObject([{ contact: 'roast_lover', message: '' }]);
    expect(answer.data.lead.sent).toContain('roast_lover');
  });

  it('finds the number they typed in the field, and nothing is sent by itself', async () => {
    const answer = await finish('电话 13800138000', { contact: '13800138000' });
    expect(answer.data.lead.value).toBe('13800138000');
    expect(phone.sent('contact')).toHaveLength(0);
  });
});

describe('when something is not set up', () => {
  const refuse = (code: string) => (call: Call) => call.success(403, { error: { code, message: '' } });

  it.each([
    [
      'the domain is not on the list',
      (call: Call) => call.fail('request:fail url not in domain list'),
      'request 合法域名',
    ],
    ['the AppID is not allowed', refuse('origin_not_allowed'), 'wx0123456789abcdef'],
    ['the site does not exist', refuse('unknown_site'), 'site 属性'],
  ])('tells whoever builds it that %s', async (_, reply, words) => {
    boot = reply;
    start({ envVersion: 'develop' });
    const page = phone.mount('index', properties);
    await settle();
    expect(page.data.button).toBe('bubble');
    expect(page.data.problem).toContain(words);
    expect(vi.mocked(console.warn).mock.calls.flat().join()).toContain(words);
  });

  it('says that a text was translated, and leads to the original and back', async () => {
    const base = { createdAt: 1, status: 'done', pageUrl: null, pageTitle: null };
    const original = { lang: 'zh-Hans', text: '保修 2 年。', state: 'ok' };
    const messages = [
      { ...base, id: 'u1', role: 'user', text: 'Warranty?', translation: { ...original, text: '保修？' } },
      {
        ...base,
        id: 'a1',
        role: 'assistant',
        mode: 'faq',
        lang: 'en',
        text: '2 **years**.',
        translation: original,
      },
      { ...base, id: 's1', role: 'assistant', mode: 'human', author: 'Lin', text: '你好' },
    ];
    boot = (call) =>
      call.success(200, { config, suggestions: [], session: { token: 't1.secret', messages, human: null } });
    start({ language: 'en' });
    const page = phone.mount('index', { ...properties, lang: 'en' });
    await settle();
    page.open();
    await settle();
    const turns = () => page.data.groups[0].turns;
    // What a question means to the team is not shown.
    expect(turns()[0].text).toBe('Warranty?');
    const { home } = page.data;
    const answer = phone.mount('answer/index', { home, turn: 'a1', awake: true });
    expect(answer.data).toMatchObject({ line: 'Translated automatically · ', button: 'Show original' });
    answer.switchReading();
    expect(answer.data).toMatchObject({ line: '', button: 'Show translation' });
    expect(answer.data.rows[0].spans[0].text).toBe('保修 2 年。');
    answer.copyAnswer();
    expect(phone.shown.copied).toEqual(['保修 2 年。 (Written by AI)']);

    // The translation of what a person wrote comes a moment later, as the same message.
    expect(turns()[2]).toMatchObject({ line: '', button: '', spans: [{ text: '你好' }] });
    const { chat } = phone.require('lib/assistant').assistantOf(home);
    const late = { ...messages[2], translation: { lang: 'en', text: 'Hello', state: 'ok' } };
    expect(chat.add(late)).toBe(false);
    await settle();
    expect(turns()).toHaveLength(3);
    expect(turns()[2]).toMatchObject({ button: 'Show original', spans: [{ text: 'Hello' }] });
    page.switchReading({ currentTarget: { dataset: { key: 's1' } } });
    expect(turns()[2]).toMatchObject({ button: 'Show translation', spans: [{ text: '你好' }] });
  });

  it('names the automatic translation, and says so when there is none', async () => {
    const base = { createdAt: 1, role: 'assistant', status: 'done', pageUrl: null, pageTitle: null };
    let message: object = { ...base, id: 'a1', mode: 'llm', lang: 'en', text: 'Two years.' };
    boot = (call) =>
      call.success(200, {
        config,
        suggestions: [],
        session: { token: 't1.secret', messages: [message], human: null },
      });
    const look = async () => {
      start();
      const page = phone.mount('index', properties);
      await settle();
      page.open();
      await settle();
      const answer = phone.mount('answer/index', { home: page.data.home, turn: 'a1', awake: true });
      return [page.data.notice, answer.data.line, answer.data.button];
    };
    expect(await look()).toEqual(['内容由 AI 生成并自动翻译，可能有误', '', '']);
    message = { ...message, translation: { lang: 'en', text: '', state: 'failed' } };
    expect(await look()).toEqual(['内容由 AI 生成，可能有误', '这段没能翻译，先显示原文。', '']);
  });

  it('does not show visitors a button that leads nowhere', async () => {
    boot = refuse('origin_not_allowed');
    const page = phone.mount('index', properties);
    await settle();
    expect(page.data.button).toBe('');
  });

  it('asks for an update of an old WeChat', async () => {
    start({ SDKVersion: '2.20.0' });
    const page = phone.mount('index', properties);
    await settle();
    page.open();
    expect(page.data.level).toBe('closed');
    expect(phone.shown.dialogs[0].title).toBe('请更新微信');
  });
});

/** WeChat's tools are not available to these tests, so they check what those would complain about first. */
describe('the files', () => {
  it('name only values and methods that exist', () => {
    for (const part of ['index', 'sheet/index', 'answer/index']) {
      const wxml = read(`${part}.wxml`).replace(/<!--[\s\S]*?-->/g, '');
      const component = phone.mount(part, { ...properties, home: 'https://popbell.example.com demo' });
      const known = new Set([...component.names, 'index', 'item', 'true', 'false']);
      for (const [, name] of wxml.matchAll(/wx:for-(?:item|index)="(\w+)"/g)) known.add(name as string);
      for (const [, names] of wxml.matchAll(/ data="\{\{(.*?)\}\}"/g))
        for (const [, name] of (names as string).matchAll(/(\w+):/g)) known.add(name as string);
      for (const [, code] of wxml.matchAll(/\{\{(.*?)\}\}/g)) {
        const names = (code as string).replace(/'[^']*'/g, '').matchAll(/(?<![\w.])[a-z]\w*(?!\w*:)/gi);
        for (const [name] of names) expect(known, `${part}: {{${code}}}`).toContain(name);
      }
      for (const [, method] of wxml.matchAll(/(?:bind|catch):\w+="(\w+)"/g))
        expect(component[method as string], `${part}: ${method}`).toBeTypeOf('function');
      for (const [, name] of wxml.matchAll(/class="[^"]*?\bi (i-[a-z]+)/g))
        expect(read('icons.wxss')).toContain(`.${name}`);
    }
  });

  it('are where the example says they are', () => {
    const root = join(FOLDER, '..');
    const app = JSON.parse(readFileSync(join(root, 'app.json'), 'utf8'));
    for (const page of [...app.pages, ...Object.values(app.usingComponents)])
      for (const kind of ['js', 'json', 'wxml', 'wxss'])
        expect(existsSync(join(root, `${page}.${kind}`))).toBe(true);
  });

  it('use no selectors that components may not have', () => {
    for (const name of files.filter((file) => file.endsWith('.wxss'))) {
      const css = read(name)
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/@keyframes[^{]*\{(?:[^{}]*\{[^}]*\})*\s*\}/g, '')
        .replace(/@media[^{]*\{/g, '');
      for (const [, selector] of css.matchAll(/([^{};]+)\{/g))
        for (const part of (selector as string).split(/[\s,>+~]+/).filter(Boolean))
          expect(part, `${name}: ${selector}`).toMatch(/^(:host|[.@:])/);
    }
  });

  it('use no syntax newer than 2018', async () => {
    for (const name of files.filter((file) => file.endsWith('.js'))) {
      const code = read(name);
      const plain = await transform(code, { target: 'esnext' });
      expect((await transform(code, { target: 'es2018' })).code, name).toBe(plain.code);
    }
  });
});
