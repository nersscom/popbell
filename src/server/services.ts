import { createChat } from './chat/index.ts';
import type { Config, Llm, Logger, Services } from './contracts.ts';
import type { Db } from './db/index.ts';
import { noteLimit } from './events.ts';
import { createKnowledge } from './knowledge/index.ts';
import { createLive } from './live/index.ts';
import { createLlm } from './llm/index.ts';
import { createPrep } from './prep/index.ts';
import { createGuard } from './security/guard.ts';
import { createSites } from './sites.ts';
import { createUsage } from './usage.ts';

/** Everything that works on one database. Whoever has an add-on puts it into `extension` afterwards. */
export function createServices(
  config: Config,
  log: Logger,
  db: Db,
  llm: Llm = createLlm({ db, config, log }),
): Services {
  const sites = createSites(db, config);
  const usage = createUsage(db);
  const guard = createGuard({
    config,
    usage,
    limitReached(siteId, limit) {
      // The visitor gets an answer without the model, whether or not this can be written down.
      try {
        noteLimit(db, siteId, limit);
      } catch (err) {
        log.warn('a limit could not be written down', { site: siteId, error: String(err) });
      }
    },
  });
  /** Asked at the moment of use, because an add-on is made with these services and so after them. */
  const addOn = () => services.extension;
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
    addOn,
  });
  const prep = createPrep({ db, log, sites, guard, usage, knowledge, llm });
  const parts = { db, log, config, sites, usage, chat, prep, addOn };
  const live = createLive(parts);
  const services: Services = {
    ...{ config, log, db, sites, guard, usage, knowledge, llm, chat, live, prep },
    extension: null,
  };
  return services;
}
