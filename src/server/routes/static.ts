import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import { type Context, Hono } from 'hono';
import type { Config } from '../contracts.ts';
import type { Extension } from '../extension/index.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.zip': 'application/zip',
};
/** Where the website of the project stands. Its pages name this address to search engines and in previews of links. */
const HOME = 'https://popbell.dev';
const COMPRESSIBLE = /^(text\/|application\/(?!zip)|image\/svg)/;

interface Asset {
  version: string;
  etag: string;
  type: string;
  raw: Buffer;
  /** Compressed once, with the slowest setting, because the result is sent many times. */
  gzip?: Buffer;
  br?: Buffer;
}

const compressGzip = promisify(gzip);
const compressBrotli = promisify(brotliCompress);

/** Serves the build output from memory. A changed file is noticed within a second, which `npm run dev` needs. */
export function staticFiles(
  config: Pick<Config, 'publicDir' | 'publicUrl' | 'demo' | 'website'>,
  extension: () => Extension | null = () => null,
): Hono {
  const app = new Hono();
  const cache = new Map<string, { asset: Promise<Asset | null>; checkedAt: number }>();

  const atHome = (raw: Buffer, type: string, path: string) =>
    path.startsWith('website/') && config.publicUrl && /html|xml|plain/.test(type)
      ? Buffer.from(raw.toString().replaceAll(HOME, config.publicUrl))
      : raw;

  function find(path: string): Promise<Asset | null> {
    const cached = cache.get(path);
    if (cached && Date.now() - cached.checkedAt < 1000) return cached.asset;
    const asset = load(join(config.publicDir, path), cached?.asset, (raw, type) =>
      atHome(raw, type, path),
    ).catch(() => null);
    cache.set(path, { asset, checkedAt: Date.now() });
    // Only names of real files stay, so that guessing paths cannot fill the cache.
    asset.then((found) => found ?? cache.delete(path));
    return asset;
  }

  async function serve(c: Context, path: string, headers: Record<string, string>): Promise<Response> {
    const asset = await find(path);
    return asset ? send(c, asset, headers) : c.notFound();
  }

  function send(c: Context, asset: Asset, headers: Record<string, string>): Response {
    for (const [name, value] of Object.entries(headers)) c.header(name, value);
    c.header('ETag', asset.etag);
    c.header('Vary', 'Accept-Encoding');
    if (c.req.header('if-none-match')?.includes(asset.etag)) return c.body(null, 304);
    c.header('Content-Type', asset.type);
    const accepted = c.req.header('accept-encoding') ?? '';
    const encoding = asset.br && /\bbr\b/.test(accepted) ? 'br' : /\bgzip\b/.test(accepted) ? 'gzip' : null;
    const compressed = encoding && asset[encoding];
    if (compressed) c.header('Content-Encoding', encoding);
    return c.body(new Uint8Array(compressed || asset.raw));
  }

  app.get('/popbell.js', (c) =>
    serve(c, 'popbell.js', {
      'Cache-Control': 'public, max-age=300, stale-while-revalidate=86400',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      // Lets a site load it with crossorigin="anonymous" and an integrity hash.
      'Access-Control-Allow-Origin': '*',
    }),
  );

  // How an AI agent works with the admin API. Each server has the text that fits its own version.
  for (const [name, lang] of [
    ['agent.md', 'en'],
    ['agent.zh.md', 'zh'],
  ] as const) {
    let whole: { from: Asset; more: string; asset: Promise<Asset> } | undefined;
    app.get(`/${name}`, async (c) => {
      const headers = { 'Cache-Control': 'no-cache' };
      const more = extension()?.guide?.[lang];
      const from = more && (await find(name));
      if (!from) return serve(c, name, headers);
      if (whole?.from !== from || whole.more !== more) {
        const text = Buffer.from(`${from.raw.toString().trimEnd()}\n\n${more.trim()}\n`);
        whole = { from, more, asset: pack(text, TYPES['.md']!) };
      }
      return send(c, await whole.asset, headers);
    });
  }

  /** `dir`: where its files are, when that is not the prefix. */
  const page = (prefix: string, headers: Record<string, string>, dir = prefix.slice(1)) => {
    if (prefix) app.get(prefix, (c) => c.redirect(`${prefix}/`, 301));
    app.get(`${prefix}/*`, async (c, next) => {
      const file = toFile(c.req.path.slice(prefix.length));
      return file && (await find(`${dir}/${file}`)) ? serve(c, `${dir}/${file}`, headers) : next();
    });
  };
  const consoleHeaders = {
    'Cache-Control': 'no-cache',
    'Content-Security-Policy': csp("frame-ancestors 'none'"),
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
  };
  const siteHeaders = {
    'Cache-Control': 'no-cache',
    'Content-Security-Policy': csp("frame-ancestors 'self'"),
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  };
  let addition: { script: Buffer; asset: Promise<Asset> } | undefined;
  app.get('/admin/extension.js', async (c) => {
    const script = extension()?.console?.script;
    if (!script) return c.notFound();
    if (addition?.script !== script) addition = { script, asset: pack(script, TYPES['.js']!) };
    return send(c, await addition.asset, consoleHeaders);
  });
  page('/admin', consoleHeaders);
  if (config.demo) {
    // Without the slash the relative links of the Chinese pages would lead to the English ones.
    app.get('/demo/zh', (c) => c.redirect('/demo/zh/', 301));
    page('/demo', siteHeaders);
  }
  if (config.website) {
    page('/try', consoleHeaders, 'admin');
    // Last: it answers for every path that is left.
    page('', siteHeaders, 'website');
    // Whoever follows a wrong link gets a page to go on from. Programs get the usual JSON.
    app.get('/*', async (c) => {
      if (!c.req.header('accept')?.includes('text/html')) return c.notFound();
      c.status(404);
      return serve(c, 'website/404.html', { ...siteHeaders, 'X-Robots-Tag': 'noindex' });
    });
  }
  return app;
}

/** Styles are the only inline content: the widget puts its style sheet into a shadow root. */
function csp(extra: string): string {
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "frame-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    extra,
  ].join('; ');
}

/** "/" → index.html, "/zh/pricing" → zh/pricing.html. Null for anything that is not a plain path. */
function toFile(path: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return null;
  }
  // No segment may start with a dot, which rules out "..", and no name may hold a separator.
  if (!/^(\/[\w-][\w.-]*)*\/?$/.test(decoded)) return null;
  const file = decoded.endsWith('/') ? `${decoded}index.html` : decoded;
  return (extname(file) ? file : `${file}.html`).slice(1);
}

async function load(
  file: string,
  previous: Promise<Asset | null> | undefined,
  adapt: (raw: Buffer, type: string) => Buffer,
): Promise<Asset | null> {
  const info = await stat(file);
  if (!info.isFile()) return null;
  const version = `${info.mtimeMs}-${info.size}`;
  const old = await previous;
  if (old?.version === version) return old;

  const type = TYPES[extname(file)] ?? 'application/octet-stream';
  return pack(adapt(await readFile(file), type), type, version);
}

async function pack(raw: Buffer, type: string, version = ''): Promise<Asset> {
  const etag = `W/"${createHash('sha256').update(raw).digest('base64url').slice(0, 20)}"`;
  const asset: Asset = { version, etag, type, raw };
  if (COMPRESSIBLE.test(type) && raw.length > 512) {
    [asset.gzip, asset.br] = await Promise.all([
      compressGzip(raw, { level: 9 }),
      compressBrotli(raw, { params: { [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }),
    ]);
  }
  return asset;
}
