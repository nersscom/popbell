import './browser.ts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type Route, SITE_PAGES } from '../../../src/admin/lib/router.ts';
import { recheckPerson } from '../../../src/admin/lib/session.ts';
import { can, mayOpen, me, setMe, toasts } from '../../../src/admin/lib/store.ts';
import type { AdminMe, Role } from '../../../src/shared/api.ts';

const as = (role: Role, id = 'u1'): AdminMe => ({
  state: 'ready',
  version: '0',
  demo: false,
  csrf: 'token',
  user: { id, login: id, name: '', role },
});
const PAGES: Route['page'][] = [...SITE_PAGES, 'home', 'new-site', 'model', 'team', 'keys', 'account'];
const openFor = (role: Role) => {
  setMe(as(role));
  return PAGES.filter(mayOpen).sort();
};

beforeEach(() => {
  me.value = null;
  toasts.value = [];
});

describe('what each role sees', () => {
  it('shows nothing that needs a right before someone is signed in', () => {
    expect(can('inbox')).toBe(false);
    expect(mayOpen('team')).toBe(false);
    expect(mayOpen('keys')).toBe(false);
  });

  it('opens the pages of the role and no others', () => {
    const everybody = ['account', 'home'];
    const inbox = [...everybody, 'conversations', 'leads', 'live', 'messages', 'overview'];
    const knowledge = [...inbox, 'gaps', 'knowledge', 'prep'];
    expect(openFor('agent')).toEqual(inbox.sort());
    expect(openFor('editor')).toEqual(knowledge.sort());
    expect(openFor('owner')).toEqual([...PAGES].sort());
  });
});

describe('when a request was refused', () => {
  it('takes over a new role of the same person and says so', () => {
    setMe(as('editor'));
    expect(recheckPerson(as('editor'))).toBe(true);
    expect(toasts.value).toEqual([]);
    expect(recheckPerson(as('agent'))).toBe(true);
    expect(me.value?.user?.role).toBe('agent');
    expect(toasts.value).toHaveLength(1);
  });

  it('starts again when another person has signed in in this browser', () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { hash: '#/sites/s1/settings', reload });
    setMe(as('owner'));
    expect(recheckPerson(as('agent', 'u2'))).toBe(false);
    expect(reload).toHaveBeenCalledOnce();
  });
});
