import './browser.ts';
import { beforeAll, describe, expect, it } from 'vitest';
import { targetOf } from '../../../src/admin/lib/activity.ts';
import { lang } from '../../../src/admin/lib/store.ts';

describe('targetOf', () => {
  beforeAll(() => {
    lang.value = 'en';
  });

  it('names changed settings as the console does, each once', () => {
    const target = 'Gulu: Roast: name, baseUrl, limits.pow, limits.maxAnswerTokens, behavior.handoff.live';
    expect(targetOf({ action: 'site.update', target })).toBe(
      'Gulu: Roast: Name, Address, Usage and abuse protection, Reaching a person',
    );
    expect(targetOf({ action: 'model.update', target: 'baseUrl, apiKey, prep.apiKey' })).toBe(
      '(API address, API key, Prep model)',
    );
  });

  it('leaves everything else alone', () => {
    expect(targetOf({ action: 'document.create', target: 'Prices: name, model' })).toBe(
      'Prices: name, model',
    );
    expect(targetOf({ action: 'site.update', target: 'Gulu Roast: newField.x' })).toBe(
      'Gulu Roast: newField.x',
    );
  });
});
