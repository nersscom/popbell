import { type Browser, chromium, firefox, webkit } from 'playwright-core';

/**
 * Google Chrome unless POPBELL_BROWSER names another engine. Get those with
 * `npx playwright-core install firefox webkit`.
 */
export const BROWSER = (process.env.POPBELL_BROWSER ?? 'chrome') as 'chrome' | 'firefox' | 'webkit';

/** Starts the browser. Names under example.test lead to this machine, except in WebKit, which cannot be told. */
export function launchBrowser(): Promise<Browser> {
  if (BROWSER === 'webkit') return webkit.launch();
  if (BROWSER === 'firefox') {
    const names = ['www', 'docs', 'shop'].map((name) => `${name}.example.test`);
    return firefox.launch({ firefoxUserPrefs: { 'network.dns.localDomains': names.join() } });
  }
  return chromium.launch({
    channel: 'chrome',
    args: ['--host-resolver-rules=MAP *.example.test 127.0.0.1'],
  });
}
