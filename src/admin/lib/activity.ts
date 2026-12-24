import type { AuditEntry } from '../../shared/api.ts';
import { t } from '../i18n/index.ts';
import { lang } from './store.ts';

/** What the server calls a setting, or the group it is in, and what the console calls it. */
const settingNames = (): Record<string, string> => {
  const { nav, settings: s, leads, notify } = t.value;
  return {
    name: s.name,
    baseUrl: s.address,
    allowedOrigins: s.origins,
    appearance: nav.appearance,
    behavior: nav.appearance,
    'behavior.autoLearn': s.autoLearn,
    'behavior.instructions': s.instructions,
    'behavior.timeZone': s.timeZone,
    'behavior.handoff': s.handoff,
    'behavior.leads': leads.settings,
    'behavior.webhookUrl': notify.title,
    'behavior.weekly': notify.title,
    'behavior.autoPrep': nav.prep,
    'behavior.sources': nav.prep,
    limits: s.limits,
    privacy: s.privacy,
    channels: nav.channels,
  };
};

const modelNames = (): Record<string, string> => {
  const m = t.value.model;
  return {
    provider: m.choose,
    baseUrl: m.baseUrl,
    model: m.model,
    apiKey: m.key,
    backups: m.backup,
    embedding: m.embeddingEnable,
    prep: m.prep,
  };
};

/** "limits.pow, name" as people see it. The most precise name counts; what has none stays as it is. */
function worded(fields: string, names: Record<string, string>): string {
  const labels = fields.split(', ').map((field) => {
    for (let path = field; path; path = path.slice(0, Math.max(0, path.lastIndexOf('.')))) {
      if (Object.hasOwn(names, path)) return names[path]!;
    }
    return field;
  });
  return [...new Set(labels)].join(lang.value === 'zh' ? '、' : ', ');
}

/** What was done to what. The log names changed settings as the server does. */
export function targetOf({ action, target }: Pick<AuditEntry, 'action' | 'target'>): string {
  if (action === 'model.update') return `(${worded(target, modelNames())})`;
  // The name of the website can hold the same characters, the fields cannot.
  const at = action === 'site.update' ? target.lastIndexOf(': ') : -1;
  return at < 0 ? target : `${target.slice(0, at)}: ${worded(target.slice(at + 2), settingNames())}`;
}
