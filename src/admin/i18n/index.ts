import { computed } from '@preact/signals';
import { RequestError } from '../lib/api.ts';
import { hostOf, pathOf } from '../lib/format.ts';
import { lang } from '../lib/store.ts';
import { en } from './en.ts';
import { zh } from './zh.ts';

/** Read `t.value.section.key` in a component: it re-renders when the language changes. */
export const t = computed(() => (lang.value === 'zh' ? zh : en));

/** A page as its path, which is how owners know their pages. With `baseUrl`, a page on another host shows that too. */
export function pageName(url: string, baseUrl?: string): string {
  const path = pathOf(url);
  const bare = (address: string) => hostOf(address).replace(/^www\./, '');
  if (baseUrl && bare(url) !== bare(baseUrl)) return hostOf(url) + (path === '/' ? '' : path);
  return path === '/' ? t.value.common.homePage : path;
}

export function describeError(error: unknown): string {
  const e = t.value.errors;
  if (!(error instanceof RequestError)) return e.internal;
  if (error.problem) return t.value.files.problems[error.problem] ?? e.badRequest(error.message);
  switch (error.code) {
    case 'network':
      return e.network;
    case 'rate_limited':
    case 'busy':
      return e.rateLimited(error.retryAfter);
    case 'unauthorized':
      return error.status === 403 ? t.value.team.forbidden : e.unauthorized;
    case 'address_not_allowed':
      return e.addressNotAllowed;
    case 'person_only':
      return e.personOnly;
    case 'not_found':
    case 'unknown_site':
      return e.notFound;
    case 'conflict':
      return e.conflict;
    case 'too_long':
      return e.tooLong;
    case 'upstream_error':
      return e.upstream(error.message);
    case 'read_only':
      return t.value.shell.trial.readOnly;
    case 'internal':
      return e.internal;
    default:
      return e.badRequest(error.message);
  }
}
