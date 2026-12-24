export interface Robots {
  allows(url: URL): boolean;
  /** Seconds, or null when robots.txt names none. */
  crawlDelay: number | null;
  sitemaps: string[];
}

interface Rule {
  allow: boolean;
  pattern: string;
}

const MAX_LINES = 5000;
const MAX_PATTERN = 500;

/** Rules for one crawler: its own group when there is one, else the group for "*". */
export function parseRobots(text: string, agent: string): Robots {
  /** Only the groups that can count for this crawler. */
  const groups = new Map<string, { rules: Rule[]; delay: number | null }>();
  const sitemaps: string[] = [];
  let agents = new Set<string>();
  let inRules = false;
  for (const line of text.split(/\r\n?|\n/, MAX_LINES)) {
    // No pattern for the whole line: on one that is made for it, a pattern takes the square of its length.
    const [rule] = line.split('#', 1) as [string];
    const colon = rule.indexOf(':');
    const key = rule.slice(0, Math.max(colon, 0)).trim().toLowerCase();
    const value = rule.slice(colon + 1).trim();
    if (!/^[a-z-]+$/.test(key)) continue;
    if (key === 'sitemap') sitemaps.push(value);
    else if (key === 'user-agent') {
      // Consecutive User-agent lines share the rules that follow.
      if (inRules) agents = new Set();
      inRules = false;
      const name = value.toLowerCase();
      if (name !== '*' && (name === '' || !agent.toLowerCase().includes(name))) continue;
      agents.add(name);
      if (!groups.has(name)) groups.set(name, { rules: [], delay: null });
    } else {
      inRules = true;
      for (const name of agents) {
        const group = groups.get(name)!;
        if ((key === 'allow' || key === 'disallow') && value) {
          group.rules.push({ allow: key === 'allow', pattern: value.slice(0, MAX_PATTERN) });
        } else if (key === 'crawl-delay' && Number(value) >= 0) group.delay = Number(value);
      }
    }
  }
  const name = [...groups.keys()].find((key) => key !== '*');
  const group = groups.get(name ?? '*');
  // The longest matching pattern decides, and allow wins a tie.
  const rules = (group?.rules ?? [])
    .sort((a, b) => b.pattern.length - a.pattern.length || Number(b.allow) - Number(a.allow))
    .map((rule) => ({ ...rule, pattern: decode(rule.pattern) }));
  return {
    allows(url) {
      const path = decode(url.pathname + url.search);
      return rules.find((rule) => matches(rule.pattern, path))?.allow ?? true;
    },
    crawlDelay: group?.delay ?? null,
    sitemaps: sitemaps.slice(0, 50),
  };
}

function decode(path: string): string {
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}

/** "*" stands for anything, a final "$" for the end. Each part is looked for once, so there is no backtracking. */
function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$');
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split('*');
  if (!path.startsWith(parts[0]!)) return false;
  let at = parts[0]!.length;
  if (parts.length === 1) return !anchored || at === path.length;
  for (const part of parts.slice(1, -1)) {
    const found = path.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  const last = parts.at(-1)!;
  return anchored ? path.length - last.length >= at && path.endsWith(last) : path.indexOf(last, at) >= 0;
}
