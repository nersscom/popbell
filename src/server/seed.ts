/** Websites that come with the program: their pages ship in publicDir, so nothing has to be crawled. */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DeepPartial, Evidence, SiteSettings } from '../shared/api.ts';
import type { Services } from './contracts.ts';
import { tx } from './db/index.ts';
import { extractHtml } from './knowledge/extract.ts';
import { normalizeUrl } from './knowledge/url.ts';
import type { insertFaq } from './routes/admin-faqs.ts';
import { type Place, updateShipped } from './shipped.ts';
import { applySettings } from './site-settings.ts';

export interface OwnSite {
  /** Fixed, because the pages name it in their script tag. */
  id: string;
  name: string;
  /** Where its home page is served, with a slash at both ends. */
  path: string;
  /** Its folder in publicDir. */
  dir: string;
  /** Folders inside `dir` whose pages belong to it as well, with a slash at the end. */
  folders?: string[];
  settings: DeepPartial<SiteSettings>;
  /** `from`: the place on one of its pages that the answer is taken from, for the visitor to look at. */
  faqs: (Parameters<typeof insertFaq>[2] & { from?: { file: string; heading: string; quote: string } })[];
  /** File → questions written by hand: better than those derived from headings. */
  questions: Record<string, string[]>;
  /** Whether a page at this path came from here. Such pages are removed when they are no longer shipped. */
  owns: (pathname: string) => boolean;
}

export async function seedSite(services: Services, own: OwnSite): Promise<void> {
  const { config, db, knowledge, sites, log } = services;
  const origin = config.publicUrl || `http://localhost:${config.port}`;
  const home = origin + own.path;

  const existing = sites.get(own.id);
  const quoted: Place[] = [];
  if (!existing) {
    tx(db, () => {
      // Inserted directly because SiteStore.create chooses its own id.
      db.prepare(
        'INSERT INTO sites (id, name, base_url, allowed_origins, settings, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(
        own.id,
        own.name,
        home,
        JSON.stringify([origin]),
        JSON.stringify(applySettings({}, own.settings)),
        Date.now(),
      );
      quoted.push(...updateShipped(db, sites, sites.get(own.id)!, own, true).places);
    });
    knowledge.bumpVersion(own.id);
  } else if (existing.baseUrl !== home) {
    // The server or the pages have moved. Settings and FAQs that the operator edited stay as they are, except for the
    // questions that belong to an address.
    const pinned = own.settings.behavior?.pinned as SiteSettings['behavior']['pinned'] | undefined;
    const samePath = new URL(existing.baseUrl).pathname === own.path;
    sites.update(own.id, {
      baseUrl: home,
      allowedOrigins: [origin],
      ...(!samePath && pinned && { settings: { behavior: { pinned } } }),
    });
    // The passages behind the answers have moved along.
    for (const { question, from } of own.faqs) {
      const kept = db
        .prepare("SELECT id FROM faqs WHERE site_id = ? AND question = ? AND evidence <> '[]'")
        .get(own.id, question) as { id: string } | undefined;
      if (kept && from) quoted.push({ id: kept.id, ...from });
    }
  }

  if (existing) {
    const { places, changed } = tx(db, () => updateShipped(db, sites, sites.get(own.id)!, own, false));
    quoted.push(...places);
    if (changed) {
      knowledge.bumpVersion(own.id);
      log.info('Answers and settings that come with the program are up to date', { site: own.name });
    }
  }

  const dir = join(config.publicDir, own.dir);
  const files: string[] = [];
  for (const folder of ['', ...(own.folders ?? [])]) {
    const names = await readdir(join(dir, folder)).catch(() => []);
    files.push(...names.filter((name) => name.endsWith('.html')).map((name) => folder + name));
  }
  files.sort();
  if (files.length === 0) {
    log.warn('The pages of a website that comes with the program are missing', { dir });
    return;
  }

  const keys = new Set<string>();
  for (const file of files) {
    const url = home + file.replace(/(^|\/)index\.html$/, '$1');
    const page = extractHtml(await readFile(join(dir, file), 'utf8'), url);
    if (page.noindex) continue;
    keys.add(normalizeUrl(url));
    const { id, changed } = await knowledge.upsert(own.id, {
      kind: 'page',
      url,
      title: page.title,
      content: page.content,
      headings: page.headings,
    });
    // Only with new content, so that questions edited in the console survive a restart.
    const questions = changed && own.questions[file];
    if (questions) {
      db.prepare('UPDATE documents SET suggestions = ? WHERE id = ?').run(JSON.stringify(questions), id);
    }
    for (const { id: faq, heading, quote } of quoted.filter((it) => it.file === file)) {
      const evidence: Evidence = { docId: id, title: page.title, url, heading, quote };
      db.prepare('UPDATE faqs SET evidence = ? WHERE id = ?').run(JSON.stringify([evidence]), faq);
    }
  }

  // Pages left over from an earlier address or an earlier release.
  const stored = db
    .prepare("SELECT id, url_key AS key FROM documents WHERE site_id = ? AND kind = 'page'")
    .all(own.id) as { id: string; key: string }[];
  for (const { id, key } of stored) {
    if (!keys.has(key) && own.owns(new URL(key).pathname)) knowledge.remove(own.id, id);
  }
}
