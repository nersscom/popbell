import type { Lang } from '../shared/api.ts';
import type { Services, Site, StaffUser } from './contracts.ts';
import type { Db } from './db/index.ts';
import { askPeople, type PeopleHost } from './extension/people.ts';

const keyOf = (userId: string) => `console.lang.${userId}`;

/** What somebody reads the console in. It says so each time it opens its stream. */
export function noteConsoleLanguage(db: Db, { id }: Pick<StaffUser, 'id'>, lang: Lang): void {
  db.prepare(
    `INSERT INTO kv (key, value) VALUES (?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE value <> excluded.value`,
  ).run(keyOf(id), lang);
}

/**
 * What the people behind a website read, for messages that go to all of them: the language in which the first owner uses the
 * console, or else the one in which Prep was started. Null when neither is known.
 */
export function teamLanguage(host: PeopleHost & Pick<Services, 'db'>, site: Site): Lang | null {
  const chosen = askPeople(host, (people) => people.teamLanguage?.(site), null);
  if (chosen) return chosen;
  const { lang } = host.db
    .prepare(
      `SELECT coalesce(
         (SELECT kv.value FROM users u JOIN kv ON kv.key = '${keyOf('')}' || u.id
          WHERE u.role = 'owner' AND u.disabled = 0 ORDER BY u.created_at, u.rowid LIMIT 1),
         (SELECT json_extract(data, '$.lang') FROM prep_runs WHERE site_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1)
       ) AS lang`,
    )
    .get(site.id) as { lang: string | null };
  return lang === 'zh' || lang === 'en' ? lang : null;
}
