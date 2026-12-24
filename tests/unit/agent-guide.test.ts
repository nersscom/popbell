/** The guide for AI agents must fit the program: it is all that an agent gets to read. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.ts';
import { dutyFor } from '../../src/server/routes/permissions.ts';
import { staticFiles } from '../../src/server/routes/static.ts';
import { createAdminAuth } from '../../src/server/security/admin-auth.ts';
import { registeredRoutes } from './core/client.ts';
import { testServices } from './core/helpers.ts';

const texts = {
  en: readFileSync('docs/AGENT.md', 'utf8'),
  zh: readFileSync('docs/AGENT.zh.md', 'utf8'),
};
const languages = Object.entries(texts);

/** Each request in the reference has a heading of its own, and the line below names the role. */
const described = (text: string) =>
  [...text.matchAll(/^#### `([A-Z]+ \/\S*)`\n\n(?:Role: |角色：)(?:`(\w+)`)?/gm)].map(([, route, role]) => ({
    route: route!,
    role: role ?? 'any',
  }));
/** The table in the last part but one, about what no key may do. */
const forPeople = (text: string) =>
  [...text.matchAll(/^\| (`(?:GET|POST|PATCH|DELETE) \/.+?) \|/gm)]
    .filter(([, cell]) => /`GET \/keys`|`POST \/password`|`POST \/setup`/.test(cell!))
    .flatMap(([, cell]) => [...cell!.matchAll(/`([A-Z]+ \/[^`]+)`/g)].map(([, route]) => route!));
const blocks = (text: string) =>
  [...text.matchAll(/^ *```(\w+)\n([\s\S]*?)^ *```$/gm)].map(([, lang, code]) => ({
    lang: lang!,
    code: code!,
  }));

const s = testServices();
const routes = registeredRoutes(createApp(s.services, createAdminAuth(s.db, s.config))).map((route) => {
  const [method, path] = route.split(' ') as [string, string];
  return `${method} /${path.replace(/(?<=\/)x(?=\/|$)/g, ':id')}`;
});

describe('the guide for AI agents', () => {
  it.each(languages)(
    'describes every request of the admin API, and none that does not exist: %s',
    (_, text) => {
      const all = [...described(text).map(({ route }) => route), ...forPeople(text)];
      expect(all.toSorted()).toEqual(routes.toSorted());
    },
  );

  it.each(languages)('names the role that each request needs: %s', (_, text) => {
    const roles = { inbox: 'agent', knowledge: 'editor', manage: 'owner', any: 'any' };
    for (const { route, role } of described(text)) {
      if (route === 'GET /me') continue; // It works without a role, and is no entry in the list of permissions.
      const [method, path] = route.split(' ') as [string, string];
      expect(role, route).toBe(roles[dutyFor(method, path) ?? 'manage']);
    }
  });

  it('says the same in both languages', () => {
    expect(described(texts.zh)).toEqual(described(texts.en));
    const [en, zh] = [blocks(texts.en), blocks(texts.zh)];
    expect(zh.map(({ lang }) => lang)).toEqual(en.map(({ lang }) => lang));
    const requests = (code: string) =>
      [...code.matchAll(/curl [^\n]*?(?:-X (\w+) )?"\$POPBELL_URL([^"]+)"/g)].map(
        ([, method = 'GET', path]) => `${method} ${path}`,
      );
    en.forEach(({ lang, code }, i) => {
      if (lang === 'bash') expect(requests(zh[i]!.code), code).toEqual(requests(code));
      if (lang === 'json') expect(shapeOf(zh[i]!.code), code).toEqual(shapeOf(code));
    });
  });

  it.each(languages)('sends the key in every example, and nowhere else: %s', (_, text) => {
    for (const { lang, code } of blocks(text)) {
      if (lang !== 'bash') continue;
      for (const command of code.split(/^(?=curl )/m).filter((line) => line.startsWith('curl '))) {
        expect(command).toMatch(/^curl [^"]*"\$POPBELL_URL\/admin\/api\//);
        expect(command).toContain('-H "Authorization: Bearer $POPBELL_API_KEY"');
      }
    }
    expect(text).not.toMatch(/popbell_[0-9a-z]{8}|@@/);
  });

  it.each(languages)('has no link that breaks when a server sends it: %s', (_, text) => {
    const targets = [...text.matchAll(/\]\(([^)]+)\)/g)].map(([, target]) => target!);
    expect(targets.filter((target) => !/^(#|https:\/\/|AGENT(\.zh)?\.md$)/.test(target))).toEqual([]);
  });

  it('is on every server, as Markdown', async () => {
    const publicDir = mkdtempSync(join(tmpdir(), 'popbell-guide-'));
    try {
      writeFileSync(join(publicDir, 'agent.md'), '# Guide');
      writeFileSync(join(publicDir, 'agent.zh.md'), '# 说明');
      for (const website of [false, true]) {
        const app = staticFiles({ publicDir, publicUrl: '', demo: false, website });
        const res = await app.request('/agent.zh.md');
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
        expect(res.headers.get('cache-control')).toBe('no-cache');
        expect(await res.text()).toBe('# 说明');
        expect(await (await app.request('/agent.md')).text()).toBe('# Guide');
      }
    } finally {
      rmSync(publicDir, { recursive: true, force: true });
    }
  });
});

/** The names of all fields, without the values, which differ between the languages. */
function shapeOf(code: string): unknown {
  const shape = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(shape)
      : value && typeof value === 'object'
        ? Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, shape(inner)]))
        : null;
  return code
    .trim()
    .split(/\n(?=\{)/)
    .map((json) => shape(JSON.parse(json)));
}
