import type { SiteSettings } from './api.ts';

/** Hosts whose links are clickable in answers: the site's own, its sources and the contact page. */
export function linkHosts(
  site: { baseUrl: string; allowedOrigins: string[]; settings: SiteSettings },
  own: (string | undefined)[] = [],
): string[] {
  const { handoff, sources } = site.settings.behavior;
  const hosts = [site.baseUrl, handoff.url, ...site.allowedOrigins, ...sources, ...own].flatMap((url) =>
    // "https://*.example.com" stays "*.example.com".
    url
      ? url
          .replace(/^https?:\/\//i, '')
          .replace(/[/?#].*$/, '')
          .toLowerCase()
      : [],
  );
  return [...new Set(hosts)];
}
