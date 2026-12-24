import { beforeEach, describe, expect, it } from 'vitest';
import { navigate, parseRoute, route, sitePath, startRouter } from '../../../src/admin/lib/router.ts';
import { followLink } from './browser.ts';

describe('parseRoute', () => {
  it('reads back what sitePath writes', () => {
    expect(parseRoute(sitePath('s/1', 'knowledge', 'doc', 'a b'))).toEqual({
      page: 'knowledge',
      siteId: 's/1',
      rest: ['doc', 'a b'],
    });
  });

  it('takes the code out of an invitation link', () => {
    expect(parseRoute('#/join/join_Ab12')).toEqual({ page: 'join', code: 'join_Ab12' });
    expect(parseRoute('#/join')).toEqual({ page: 'home' });
    expect(parseRoute('#/join/')).toEqual({ page: 'home' });
  });

  it('takes the token out of the link of the first start', () => {
    expect(parseRoute('#/setup/setup_Ab-1_2')).toEqual({ page: 'home', setupToken: 'setup_Ab-1_2' });
    expect(parseRoute('#/setup')).toEqual({ page: 'home' });
  });

  it('knows the pages of an add-on by their name only', () => {
    expect(parseRoute('#/extension/a%20b/c')).toEqual({ page: 'extension', name: 'a b' });
    expect(parseRoute('#/extension')).toEqual({ page: 'home' });
  });

  it('survives addresses that nobody meant to type', () => {
    expect(parseRoute('')).toEqual({ page: 'home' });
    expect(parseRoute('#/sites')).toEqual({ page: 'home' });
    expect(parseRoute('#/keys/x')).toEqual({ page: 'keys' });
    expect(parseRoute('#/constructor')).toEqual({ page: 'home' });
    expect(parseRoute('#/sites/%E0%A4%A/settings')).toMatchObject({ siteId: '%E0%A4%A', page: 'settings' });
    expect(parseRoute('#/sites/s1/__proto__/x')).toEqual({ page: 'overview', siteId: 's1', rest: [] });
  });
});

describe('leaving a page with unsaved changes', () => {
  let unsaved = false;
  let answer: (leave: boolean) => void = () => {};
  startRouter(() => {
    if (!unsaved) return true;
    return new Promise<boolean>((resolve) => {
      answer = resolve;
    });
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve));

  beforeEach(() => {
    unsaved = false;
    navigate('#/account');
  });

  it('changes the page at once when nothing would be lost', () => {
    followLink('#/model');
    expect(route.value).toEqual({ page: 'model' });
  });

  it('stays, with its own address, until the owner agrees', async () => {
    unsaved = true;
    followLink('#/model');
    expect(route.value).toEqual({ page: 'account' });
    expect(location.hash).toBe('#/account');
    answer(false);
    await settle();
    expect(route.value).toEqual({ page: 'account' });

    followLink('#/model');
    answer(true);
    await settle();
    expect(route.value).toEqual({ page: 'model' });
    expect(location.hash).toBe('#/model');
  });

  it('keeps "back" working after the owner has decided to stay', async () => {
    navigate('#/team');
    unsaved = true;
    history.go(-1);
    expect(location.hash).toBe('#/team');
    answer(false);
    await settle();
    expect(route.value).toEqual({ page: 'team' });

    history.go(-1);
    answer(true);
    await settle();
    expect(route.value).toEqual({ page: 'account' });
    expect(location.hash).toBe('#/account');

    unsaved = false;
    history.go(1);
    expect(route.value).toEqual({ page: 'team' });
  });
});
