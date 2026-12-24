import type { PrepSource } from '../../shared/api.ts';
import type { OutsideLinks, Services, Site } from '../contracts.ts';
import { type Db, tx } from '../db/index.ts';
import type { Ask, AskContext } from './ask.ts';
import { readable } from './check.ts';
import { placesPrompt } from './prompts.ts';

const MAX_SUGGESTED = 5;
/** The most linked ones. What hardly any page links to is hardly the owner's own. */
const MAX_JUDGED = 30;
const LINKED = {
  zh: '你的网页链接到这里，可能也是你们自己的内容。',
  en: 'Your pages link to it, and it may be yours as well.',
};

/** Places outside the known pages that seem to belong to the owner. */
export function createPlaces(deps: { db: Db; ask: Ask; knowledge: Services['knowledge'] }) {
  const { db, ask, knowledge } = deps;
  const all = db.prepare('SELECT origin, status, reason FROM prep_sources WHERE site_id = ?');
  const put = db.prepare(`
    INSERT INTO prep_sources (site_id, origin, status, reason, updated_at) SELECT id, ?, ?, ?, ? FROM sites WHERE id = ?
    ON CONFLICT (site_id, origin) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at`);
  const rowsOf = (siteId: string) => all.all(siteId) as { origin: string; status: string; reason: string }[];

  return {
    /** What waits for the owner's decision, the most linked first. */
    suggested(siteId: string): PrepSource[] {
      const open = new Map(
        rowsOf(siteId).flatMap(({ origin, status, reason }) =>
          status === 'suggested' ? [[origin, reason]] : [],
        ),
      );
      if (open.size === 0) return [];
      return knowledge.outsideLinks(siteId).flatMap(({ origin, links, examples }) => {
        const reason = open.get(origin);
        return reason === undefined ? [] : [{ origin, reason, links, examples: examples.slice(0, 3) }];
      });
    },

    /** Lets the model look at origins that it has not seen yet. */
    async judge(site: Site, context: AskContext): Promise<void> {
      const rows = rowsOf(site.id);
      const free = MAX_SUGGESTED - rows.filter(({ status }) => status === 'suggested').length;
      const seen = new Set([...rows.map(({ origin }) => origin), ...site.settings.behavior.sources]);
      const found: OutsideLinks[] =
        free > 0 ? knowledge.outsideLinks(site.id).filter(({ origin }) => !seen.has(origin)) : [];
      if (found.length === 0) return;
      const asked = found.slice(0, MAX_JUDGED);
      const judged = await ask(placesPrompt(site, asked, context.lang), context);
      if (!judged) return;
      let left = free;
      tx(db, () => {
        for (const { n, worth, reason } of judged) {
          // One too many is not remembered, and gets its turn when the owner has decided about the others.
          if (worth && left-- <= 0) continue;
          put.run(
            asked[n - 1]!.origin,
            worth ? 'suggested' : 'useless',
            readable(reason, context.lang, LINKED),
            Date.now(),
            site.id,
          );
        }
      });
    },

    /** False when the origin does not wait for a decision. */
    decide(siteId: string, origin: string, accept: boolean): boolean {
      const row = rowsOf(siteId).find((known) => known.origin === origin);
      if (row?.status !== 'suggested') return false;
      put.run(origin, accept ? 'accepted' : 'dismissed', row.reason, Date.now(), siteId);
      return true;
    },
  };
}

export type Places = ReturnType<typeof createPlaces>;
