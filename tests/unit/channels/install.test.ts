import { afterEach, describe, expect, it } from 'vitest';
import { parsePolicies } from '../../../src/server/channels/csp.ts';
import { judge } from '../../../src/server/channels/install.ts';
import type { InstallCheck } from '../../../src/shared/api.ts';
import { closeWebsites, website } from '../knowledge/website.ts';
import { SERVER, start } from './world.ts';

const PAGE = 'https://www.example.com/shop/';
const TAG = `<script src="${SERVER}/popbell.js" data-site="site_1" async></script>`;

const check = (html: string, { csp = '', page = PAGE, siteAt = null as string | null } = {}) => {
  const { result, detail } = judge(html, new URL(page), parsePolicies(csp), {
    site: { id: 'site_1' },
    server: SERVER,
    isServer: (origin) => origin === SERVER,
    siteAt: () => siteAt,
  });
  return `${result}: ${detail}`;
};

describe('finding the script', () => {
  it.each([
    ['as we show it', TAG],
    ['with single quotes', `<script async data-site='site_1' src='${SERVER}/popbell.js'></script>`],
    ['without quotes', `<SCRIPT data-site=site_1 SRC=${SERVER}/popbell.js></SCRIPT>`],
    [
      'over several lines',
      `<script\n  defer\n  src = "${SERVER}/popbell.js?v=2"\n  data-site = "site_1"\n></script>`,
    ],
    ['without a scheme', '<script src="//assistant.example.net/popbell.js" data-site="site_1"></script>'],
    ['with <base>', `<base href="${SERVER}/"><script src="popbell.js" data-site="site_1"></script>`],
    ['as a module', `<script type="module" src="${SERVER}/popbell.js" data-site="site_1"></script>`],
    ['after a script that writes HTML', `<script>document.write("<!-- <script>")</script>${TAG}`],
    [
      'after a copy from somewhere else',
      `<script src="/vendor/popbell.js" type="text/plain"></script>${TAG}`,
    ],
  ])('sees it %s', (_name, html) => {
    expect(check(html)).toMatch(/^ok: /);
  });

  it.each([
    ['no script', '<p>Hi</p>'],
    ['a comment', `<!-- ${TAG} -->`],
    ['a comment that never ends', `<!-- ${TAG}`],
    ['text in another script', `<script>const a = '<script src="${SERVER}/popbell.js">';</script>`],
    ['a text field', `<textarea>${TAG}</textarea>`],
    ['noscript', `<noscript>${TAG}</noscript>`],
    ['a template', `<template>${TAG}</template>`],
    ['another file', `<script src="${SERVER}/other-popbell.jsx"></script>`],
    ['an attribute of another tag', `<div data-code='${TAG}'></div>`],
  ])('is not fooled by %s', (_name, html) => {
    expect(check(html)).toMatch(/^missing: /);
  });

  it.each([
    [
      'Next.js',
      `<script>self.__next_f.push([1,"[\\"$\\",\\"$L2\\",null,{\\"src\\":\\"${SERVER}/popbell.js\\",\\"data-site\\":\\"site_1\\"}]"])</script>`,
    ],
    [
      'a plugin that delays scripts',
      `<script type="rocketlazyloadscript" data-rocket-src="${SERVER}/popbell.js" data-site="site_1"></script>`,
    ],
  ])('recognises the code that %s loads later', (_name, html) => {
    expect(check(html)).toMatch(/^later: /);
    expect(check(html.replace('site_1', 'site_2'))).toMatch(/^missing: /);
  });

  it('says what may add it later', () => {
    const gtm =
      "<script>(function(w,d,s,l,i){j.src='https://www.googletagmanager.com/gtm.js?id='+i})(window,document,'script','dataLayer','GTM-ABC123')</script>";
    expect(check(gtm)).toMatch(/^missing: .*Google Tag Manager, which may add it later/);
    expect(check('<div id="app"></div>')).toMatch(/JavaScript on the page may still add it/);
    const consent = `<script type="text/plain" src="${SERVER}/popbell.js" data-site="site_1"></script>`;
    expect(check(consent)).toMatch(/^later: .*consent tool/);
  });

  it('notices another site or server', () => {
    expect(check(TAG.replace('site_1', 'site_2'))).toBe(
      'wrong_site: data-site is "site_2". It has to be "site_1".',
    );
    const bare = TAG.replace(' data-site="site_1"', '');
    expect(check(bare)).toMatch(/^wrong_site: There is no data-site/);
    expect(check(bare, { siteAt: 'site_1' })).toMatch(/^ok/);
    expect(check(TAG.replace(SERVER, 'https://old.example.net'))).toMatch(
      /^wrong_server: The script comes from https:\/\/old\.example\.net, but/,
    );
    expect(check('<script src="/popbell.js" data-site="site_1"></script>')).toMatch(/^wrong_server/);
  });

  it('is fast on a page made to be slow', () => {
    const started = performance.now();
    check('<script '.repeat(100_000));
    check('<!--'.repeat(200_000));
    check('<title>'.repeat(200_000));
    check('<a'.repeat(300_000));
    // Every script that is kept out by one policy is held against all of them.
    const none = '<meta http-equiv=content-security-policy content="script-src \'none\'">';
    const policy = `<meta http-equiv=content-security-policy content="script-src ${SERVER}">`;
    expect(check((policy + TAG).repeat(3_000) + none + TAG)).toMatch(/^ok/);
    expect(check(none + (policy + TAG).repeat(3_000))).toMatch(/^csp/);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe('Content-Security-Policy', () => {
  it.each([
    [`script-src ${SERVER}; connect-src ${SERVER}`],
    ['default-src *'],
    ['default-src https:'],
    ['script-src https://*.example.net; connect-src https://*.example.net:443'],
    ['script-src assistant.example.net/popbell.js; connect-src assistant.example.net/v1/'],
    [`default-src 'none'; script-src-elem ${SERVER}; connect-src http://assistant.example.net`],
    ["img-src 'self'; frame-ancestors 'none'"],
    [`script-src 'nonce-abc'; connect-src ${SERVER}`, TAG.replace('async', 'nonce="abc"')],
    [`script-src 'strict-dynamic' 'nonce-abc'; connect-src *`, TAG.replace('async', 'nonce="abc"')],
    [`script-src 'sha256-AbC+/='; connect-src *`, TAG.replace('async', 'integrity="sha256-AbC+/="')],
  ])('lets it work with %s', (csp, html = TAG) => {
    expect(check(html, { csp })).toMatch(/^ok/);
  });

  it.each([
    ["script-src 'self'", 'script-src'],
    ["default-src 'self'", 'default-src'],
    [`script-src ${SERVER}; script-src-elem 'self'`, 'script-src-elem'],
    [`script-src 'nonce-abc'; connect-src ${SERVER}`, 'script-src'],
    [`script-src 'strict-dynamic' 'nonce-abc' ${SERVER}`, 'script-src'],
    ["script-src 'none'", 'script-src'],
    ['script-src https://*.assistant.example.net', 'script-src'],
    ['script-src https://assistant.example.net:8443', 'script-src'],
    ['script-src https://assistant.example.net/Popbell.js', 'script-src'],
    [`script-src ${SERVER}; connect-src 'self'`, 'connect-src'],
    [`script-src ${SERVER}; default-src 'self'`, 'default-src'],
    // Two headers: both have to agree.
    [`script-src ${SERVER}, script-src 'self'`, 'script-src'],
  ])('sees that %s is in the way', (csp, directive) => {
    expect(check(TAG, { csp })).toMatch(
      new RegExp(`^csp: Content-Security-Policy: ${directive} does not allow`),
    );
  });

  it('reads the policy in a <meta> tag, which holds for what follows', () => {
    const meta = (csp: string) => `<meta content="${csp}" http-equiv="content-security-policy">`;
    expect(check(meta("script-src 'self'") + TAG)).toMatch(/^csp: .*script-src/);
    expect(check(TAG + meta("script-src 'self'"))).toMatch(/^ok/);
    expect(check(TAG + meta("connect-src 'self'"))).toMatch(/^csp: .*connect-src/);
    expect(check(`<!--${meta("script-src 'none'")}-->${TAG}`)).toMatch(/^ok/);
  });

  it('notices a script over http on an https page', () => {
    expect(
      judge('<script src="http://a.example.net/popbell.js" data-site="site_1"></script>', new URL(PAGE), [], {
        site: { id: 'site_1' },
        server: 'http://a.example.net',
        isServer: () => true,
        siteAt: () => null,
      }),
    ).toMatchObject({ result: 'csp', detail: expect.stringMatching(/needs https/) });
  });
});

describe('the check in the console', () => {
  afterEach(closeWebsites);

  async function open(routes: Parameters<typeof website>[0], allowPrivateNetwork = true) {
    const world = await start({}, { allowPrivateNetwork });
    const web = await website(routes);
    world.sites.update(world.site.id, { baseUrl: `${web.base}/`, allowedOrigins: [web.base] });
    const owner = await world.owner();
    const path = `sites/${world.site.id}/channels/check`;
    const run = (url?: string) => owner.ok<InstallCheck>('POST', path, url === undefined ? {} : { url });
    return { ...world, web, owner, path, run };
  }

  it('reads the start page, or the page that was asked for', async () => {
    const { run, site, web } = await open({ '/about': 'nothing here' });
    web.routes['/'] = `<head><script src="${SERVER}/popbell.js" data-site="${site.id}"></script>`;
    expect(await run()).toMatchObject({ url: `${web.base}/`, result: 'ok' });
    expect(await run(`${web.base}/about`)).toMatchObject({ url: `${web.base}/about`, result: 'missing' });
    expect(await run(`${web.base}/nowhere`)).toMatchObject({ result: 'unreachable', detail: 'HTTP 404' });
    web.routes['/csp'] = {
      headers: { 'content-security-policy': "script-src 'self'" },
      body: web.routes['/'] as string,
    };
    expect(await run(`${web.base}/csp`)).toMatchObject({ result: 'csp' });
  });

  it('asks no other website, not even after a redirect', async () => {
    const { run, web } = await open({ '/moved': { status: 302, headers: { location: '/' } } });
    const other = await website({ '/': 'secret' });
    web.routes['/away'] = { status: 302, headers: { location: `${other.base}/` } };
    expect(await run(`${other.base}/`)).toMatchObject({ result: 'origin' });
    expect(await run(`${web.base}/away`)).toMatchObject({
      result: 'origin',
      detail: expect.stringContaining(`redirects from ${web.base}/away`),
    });
    expect(other.requests).toEqual([]);
    expect(await run(`${web.base}/moved`)).toMatchObject({ url: `${web.base}/`, result: 'unreachable' });
  });

  it('stays out of the private network', async () => {
    const { run, web } = await open({ '/': 'internal' }, false);
    expect((await run()).result).toBe('unreachable');
    expect(web.requests).toEqual([]);
  });

  it('reads the demo website, which this server shows itself', async () => {
    const { run, web, config } = await open({ '/': 'demo' }, false);
    config.port = Number(new URL(web.base).port);
    expect((await run()).result).toBe('missing');
    const neighbour = web.base.replace('127.0.0.1', '127.0.0.2');
    expect((await run(`${neighbour}/`)).result).not.toBe('missing');
  });

  it('refuses what is no address, and too many checks', async () => {
    const { owner, path } = await open({});
    for (const url of ['file:///etc/passwd', 'https://a:b@example.com/', 5]) {
      expect((await owner.send('POST', path, { url })).status).toBe(400);
    }
    const codes = [];
    for (let i = 0; i < 11; i++) codes.push((await owner.send('POST', path, {})).status);
    expect(codes).toContain(200);
    expect(codes.at(-1)).toBe(429);
  });
});
