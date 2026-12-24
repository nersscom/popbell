/** Reads what people type into an address field. Null when it cannot be a website. */
export function readAddress(input: string): string | null {
  const text = input.trim();
  if (!text || /\s/.test(text)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text)
    ? text
    : `${isLocal(text) ? 'http' : 'https'}://${text}`;
  if (!URL.canParse(withScheme)) return null;
  const url = new URL(withScheme);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
  if (!url.hostname.includes('.') && url.hostname !== 'localhost' && !url.hostname.startsWith('['))
    return null;
  return url.pathname === '/' ? url.origin : url.origin + url.pathname;
}

const isLocal = (text: string) => /^(localhost|127\.|\[::1\])/i.test(text);

/** Whether the address leads to the machine that opens it: a visitor's own, or the container with the server. */
export function isLocalhost(url: string): boolean {
  if (!URL.canParse(url.trim())) return false;
  return /^(?:localhost|127\.[\d.]+|\[::1\])$/.test(new URL(url.trim()).hostname);
}

export function isOrigin(input: string): boolean {
  const match = /^(?:https?:\/\/)?(\*\.)?([^/?#@\s]+)\/?$/i.exec(input.trim());
  if (!match) return false;
  const host = match[2]!;
  if (host.includes('*') || !URL.canParse(`https://${host}`)) return false;
  // "https://*.com" would allow every .com website.
  return match[1]
    ? host.replace(/:\d+$/, '').includes('.')
    : host.includes('.') || /^(localhost|\[)/i.test(host);
}

/** Addresses and networks as people list them: one per line, or with commas between them. */
export const readNetworks = (text: string): string[] => [
  ...new Set(text.split(/[\s,;，；、]+/).filter(Boolean)),
];

/** Whether it looks like an IP address or a network. The server looks closer. */
export function isNetwork(text: string): boolean {
  const [, address = '', size] = /^([^/]*)(?:\/(\d{1,3}))?$/.exec(text) ?? [];
  const bits = Number(size ?? 0);
  if (address.includes(':')) return bits <= 128 && URL.canParse(`http://[${address}]/`);
  return (
    bits <= 32 &&
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(address) &&
    address.split('.').every((n) => Number(n) < 256)
  );
}

export function snippetFor(publicUrl: string, siteId: string): string {
  return `<script src="${publicUrl}/popbell.js" data-site="${siteId}" async></script>`;
}

/**
 * Leads to the page and lets the browser scroll to the quoted passage and mark it. Where the text is not found, or
 * the browser cannot do that, the page just opens.
 */
export function passageUrl(url: string, quote: string): string {
  // Half of a character pair, left by cutting a text, cannot be part of an address.
  const text = quote
    .replace(/\p{Surrogate}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text || text.length > 300 || !URL.canParse(url)) return url;
  // A plain "-" has a meaning of its own in this syntax.
  const fragment = `:~:text=${encodeURIComponent(text).replaceAll('-', '%2D')}`;
  return url.includes('#') ? `${url}${fragment}` : `${url}#${fragment}`;
}
