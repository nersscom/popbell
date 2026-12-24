import { describe, expect, it } from 'vitest';
import {
  duration,
  errorText,
  fill,
  langOf,
  setLang,
  stateText,
  TEXTS,
  t,
  uiLang,
} from '../../../src/widget/i18n.ts';
import { isTranslated, isUntranslated, readingsOf, shownText } from '../../../src/widget/translation.ts';

describe('the words of the window', () => {
  it('are there in English and Chinese, with the same names in braces', () => {
    for (const [key, both] of Object.entries(TEXTS)) {
      const texts = both.split('|');
      expect(texts, key).toHaveLength(2);
      const names = texts.map((text) => text.match(/\{\w+\}/g) ?? []);
      expect(names[0], key).toEqual(names[1]);
      // fill() has one value.
      expect(names[0]!.length, key).toBeLessThan(2);
    }
  });

  it('follow the tag: Chinese for any Chinese, English for what has no words', () => {
    for (const [tag, lang, close] of [
      ['zh-CN', 'zh-Hans', '关闭'],
      ['zh-TW', 'zh-Hans', '关闭'],
      ['en-GB', 'en', 'Close'],
      ['fr', 'en', 'Close'],
      ['', 'en', 'Close'],
    ] as const) {
      setLang(tag);
      expect([uiLang, t.close], tag).toEqual([lang, close]);
    }
  });

  it('from the server are laid over the English ones', () => {
    setLang('zh-TW', { lang: 'zh-Hant', dir: 'ltr', texts: { close: '關閉' } });
    expect([uiLang, t.close, t.send]).toEqual(['zh-Hant', '關閉', 'Send']);
    setLang('en');
    expect(t.close).toBe('Close');
  });

  it('choose the plural form of the language', () => {
    const texts = {
      moreSources: {
        one: 'jeszcze {n} źródło',
        few: 'jeszcze {n} źródła',
        many: 'jeszcze {n} źródeł',
        other: '{n}',
      },
      ahead: { other: ', przed tobą: {n}' },
    };
    setLang('pl', { lang: 'pl', dir: 'ltr', texts });
    expect([1, 3, 5, 22].map((n) => fill(t.moreSources, n))).toEqual([
      'jeszcze 1 źródło',
      'jeszcze 3 źródła',
      'jeszcze 5 źródeł',
      'jeszcze 22 źródła',
    ]);
    expect(stateText({ stage: 'waiting', since: 1, position: 2 })).toMatch(/, przed tobą: 1$/);
    setLang('en');
  });

  it('take a value as it is', () => {
    expect(fill('Signed in as {name}', "$& {n} $'")).toBe("Signed in as $& {n} $'");
    expect(duration(30_000)).toBe('30 s');
    expect(duration(120_000)).toBe('2 min');
    expect(errorText('unknown' as 'network')).toBe(t['error.other']);
  });
});

describe('the language of a text', () => {
  it('is what the server says, else what the letters say, else that of the window', () => {
    setLang('en');
    expect(langOf('Bonjour', 'fr')).toBe('fr');
    expect(langOf('保修 2 年')).toBe('zh');
    expect(langOf('保証は2年です')).toBe('ja');
    expect(langOf('보증은 2년입니다')).toBe('ko');
    expect(langOf('The machine is called 咕噜 and has a warranty of two years')).toBe('en');
    setLang('ja', { lang: 'ja', dir: 'ltr', texts: {} });
    expect(langOf('保証期間')).toBe('ja');
    setLang('en');
  });
});

describe('a message with a translation', () => {
  const base = { id: 'a', status: 'done', createdAt: 1, pageUrl: null, pageTitle: null } as const;
  const translation = { lang: 'en', text: 'two', state: 'ok' } as const;
  const said = (over: object) => ({ ...base, role: 'assistant', text: 'one', translation, ...over }) as const;

  it('shows the text as the server gives it, and has the original at hand', () => {
    const texts = (over: object) => readingsOf(said(over)).map((reading) => reading?.text);
    expect(texts({ mode: 'human' })).toEqual(['one', 'two']);
    expect(texts({ mode: 'faq' })).toEqual(['one', 'two']);
    expect(texts({ mode: 'extractive' })).toEqual(['one', 'two']);
    expect(shownText(said({ mode: 'human' }))).toBe('one');
  });

  it('keeps to itself what is only for the team', () => {
    expect(readingsOf(said({ role: 'user', mode: undefined }))).toHaveLength(1);
    expect(readingsOf(said({ mode: 'llm' }))).toHaveLength(1);
  });

  it('says when there is none', () => {
    const failed = said({ mode: 'faq', lang: 'en', translation: { lang: 'en', text: '', state: 'failed' } });
    expect(readingsOf(failed)).toHaveLength(1);
    expect([isUntranslated(failed), isTranslated(failed)]).toEqual([true, false]);
    expect(isTranslated(said({ lang: 'en' }))).toBe(true);
    expect([isTranslated(said({})), isTranslated(undefined)]).toEqual([false, false]);
  });
});
