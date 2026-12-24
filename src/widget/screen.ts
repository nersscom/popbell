import { cleanUrl } from './page.ts';

/** What the address of the chat page says. The parameters are described in docs/API.md. */
export interface Screen {
  /** The page or app screen the visitor comes from. Empty when it has no address. */
  url: string;
  title: string;
  vars: Record<string, string>;
  /** A question to send at once. */
  ask: string;
  /** Whether to show a close button, whatever is around the page. */
  close?: boolean;
  /** Who has signed in. Null when the address does not say. */
  identity: string | null;
}

export function readScreen(): Screen {
  const address = new URL(location.href);
  const { searchParams: params } = address;
  const close = params.get('close');
  const screen: Screen = {
    url: pageUrl(params.get('url') ?? ''),
    title: (params.get('title') ?? '').trim().slice(0, 200),
    vars: {},
    ask: params.get('ask') ?? '',
    identity: takeIdentity(address),
  };
  if (close) screen.close = close !== '0';
  params.forEach((value, name) => {
    if (name.startsWith('var.')) screen.vars[name.slice(4)] = value;
  });
  // Reloading the page must not ask again, and whoever gets the address must not get the identity with it.
  params.delete('ask');
  if (address.href !== location.href) history.replaceState(history.state, '', address.href);
  return screen;
}

function pageUrl(text: string): string {
  try {
    return /^https?:/i.test(text) ? cleanUrl(text) : '';
  } catch {
    return '';
  }
}

/** Takes the identity out of the fragment. */
function takeIdentity(address: URL): string | null {
  const parts = new URLSearchParams(address.hash.slice(1));
  const identity = parts.get('identity');
  if (identity !== null) address.hash = '';
  return identity;
}

/** An app may sign the visitor in while the page is open, by changing only the fragment. */
export function nextIdentity(): string | null {
  const address = new URL(location.href);
  const identity = takeIdentity(address);
  if (identity !== null) history.replaceState(history.state, '', address.href);
  return identity;
}
