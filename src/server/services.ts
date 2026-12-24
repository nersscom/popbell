import { createChat } from './chat/index.ts';
import type { Config, Llm, Logger, Services } from './contracts.ts';
import type { Db } from './db/index.ts';
import { createKnowledge } from './knowledge/index.ts';
import { createLive } from './live/index.ts';
import { createLlm } from './llm/index.ts';
import { createPrep } from './prep/index.ts';
import { createGuard } from './security/guard.ts';
import { createSites } from './sites.ts';
import { createUsage } from './usage.ts';

/** Everything that works on one database. */
export function createServices(
  config: Config,
  log: Logger,
  db: Db,
  llm: Llm = createLlm({ db, config, log }),
): Services {
  const sites = createSites(db, config);
  const usage = createUsage(db);
  const guard = createGuard({ config, usage });
  const knowledge = createKnowledge({ db, config, log, llm, sites, guard });
  // The assistant offers a person who is there, and a person who joins stops the assistant.
  const chat = createChat({
    db,
    log,
    knowledge,
    llm,
    guard,
    usage,
    sites,
    live: { online: (site) => live.online(site) },
  });
  const prep = createPrep({ db, log, sites, guard, usage, knowledge, llm });
  const live = createLive({ db, log, config, sites, usage, chat, prep });
  return { config, log, db, sites, guard, usage, knowledge, llm, chat, live, prep };
}
