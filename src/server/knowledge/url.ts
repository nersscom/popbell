const TRACKING =
  /^(utm_.*|hsa_.*|mc_[ce]id|gclid|gclsrc|gbraid|wbraid|dclid|fbclid|msclkid|yclid|twclid|ttclid|igshid|bd_vid|qhclickid|_ga|_gl|_hs.*|hm(sr|pl|cu|kw|ci)|spm|scm|ref|ref_src|referrer|isappinstalled|nsukey)$/i;

/**
 * One key per page, whatever the visitor's address bar says: no hash, tracking parameters, "www.",
 * index file, trailing slash or http/https difference. Returns "" for anything that is not a web URL.
 */
export function normalizeUrl(url: string): string {
  const u = parseWebUrl(url);
  if (!u) return '';
  const host = u.hostname.replace(/^www\./, '').replace(/\.$/, '') + (u.port ? `:${u.port}` : '');
  const path = canonicalEscapes(u.pathname)
    .replace(/\/{2,}/g, '/')
    .replace(/\/(index|default)\.(html?|php|aspx?|jsp)$/i, '/')
    .replace(/\/$/, '');
  const query = [...u.searchParams]
    .filter(([key]) => !TRACKING.test(key))
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .sort()
    .join('&');
  return `https://${host}${path}${query ? `?${query}` : ''}`;
}

/** The address without what only says where a visitor came from. */
export function withoutTracking(url: URL): string {
  const plain = new URL(url);
  plain.hash = '';
  for (const key of [...plain.searchParams.keys()]) if (TRACKING.test(key)) plain.searchParams.delete(key);
  return plain.href;
}

const MAX_LENGTH = 2048;

/** Absolute http(s) URL without credentials, or null. */
export function parseWebUrl(url: string, base?: string): URL | null {
  if (url.length > MAX_LENGTH) return null;
  try {
    const u = new URL(url, base);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.username || u.password) return null;
    // Escaped, Chinese characters take nine times the room.
    return u.href.length > MAX_LENGTH ? null : u;
  } catch {
    return null;
  }
}

/** "%7e" and "~", "%e4" and "%E4" are the same path. */
function canonicalEscapes(path: string): string {
  return path.replace(/%[0-9a-f]{2}/gi, (code) => {
    const char = String.fromCharCode(Number.parseInt(code.slice(1), 16));
    return /[A-Za-z0-9\-._~]/.test(char) ? char : code.toUpperCase();
  });
}
