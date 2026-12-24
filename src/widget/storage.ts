/** Storage that never throws: private modes and blocked third-party storage fall back to memory. */
export interface Store {
  get(key: string): string | null;
  set(key: string, value: string | null): void;
}

export function webStore(kind: 'localStorage' | 'sessionStorage'): Store {
  const memory = new Map<string, string>();
  return {
    get(key) {
      try {
        return window[kind].getItem(key) ?? memory.get(key) ?? null;
      } catch {
        return memory.get(key) ?? null;
      }
    },
    set(key, value) {
      if (value === null) memory.delete(key);
      else memory.set(key, value);
      try {
        if (value === null) window[kind].removeItem(key);
        else window[kind].setItem(key, value);
        memory.delete(key);
      } catch {
        // Kept in memory for this page.
      }
    },
  };
}

/** First-party cookie on a parent domain, so shop.example.com and docs.example.com share one conversation. */
export function cookieStore(domain: string, fallback: Store): Store {
  const name = (key: string) => key.replace(/[^\w-]/g, '_');
  return {
    get(key) {
      const match = document.cookie.split('; ').find((c) => c.startsWith(`${name(key)}=`));
      return match ? decodeURIComponent(match.slice(name(key).length + 1)) : fallback.get(key);
    },
    set(key, value) {
      const age = value === null ? 0 : 60 * 60 * 24 * 90;
      const secure = location.protocol === 'https:' ? '; Secure' : '';
      // biome-ignore lint/suspicious/noDocumentCookie: the Cookie Store API is missing in Safari and on http.
      document.cookie = `${name(key)}=${encodeURIComponent(value ?? '')}; Domain=${domain}; Path=/; Max-Age=${age}; SameSite=Lax${secure}`;
      fallback.set(key, value);
    },
  };
}
