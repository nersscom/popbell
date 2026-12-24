import './browser.ts';
import { describe, expect, it } from 'vitest';
import { leaveQuestion, markDirty } from '../../../src/admin/lib/store.ts';

describe('the question for whoever leaves', () => {
  it('is the one of what is open, or the one about typed text', () => {
    const form = Symbol();
    const key = Symbol();
    markDirty(form, true);
    expect(leaveQuestion()).toBeUndefined();
    markDirty(key, true, () => ({ title: 'Saved?', body: '', confirm: 'Yes' }));
    expect(leaveQuestion()?.title).toBe('Saved?');
    markDirty(key, false);
    expect(leaveQuestion()).toBeUndefined();
    markDirty(form, false);
  });
});
