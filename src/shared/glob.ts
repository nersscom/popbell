/**
 * Matches a URL path against a glob: `*` stays inside one path segment, `**` crosses segments.
 * "/docs/**" also matches "/docs". Case and trailing slashes are ignored, query and hash are not looked at.
 */
export function matchPath(glob: string, path: string): boolean {
  const pattern = clean(glob);
  if (!pattern) return false;
  const target = clean(path) || '/';
  if (pattern.endsWith('/**') && run(pattern.slice(0, -3) || '/', target)) return true;
  return run(pattern, target);
}

function clean(value: string): string {
  let path = value.trim().replace(/^https?:\/\/[^/?#]*/i, '');
  const end = path.search(/[?#]/);
  if (end >= 0) path = path.slice(0, end);
  if (!path) return '';
  try {
    path = decodeURI(path);
  } catch {
    // A malformed escape is compared as written.
  }
  path = `/${path.toLowerCase()}`.replace(/\/{2,}/g, '/');
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
}

/** Tracks which pattern positions are reachable, so stacked wildcards cannot backtrack exponentially. */
function run(pattern: string, path: string): boolean {
  const parts = pattern.match(/\*\*+|\*|[^*]/gu) ?? [];
  let reach = new Array<boolean>(parts.length + 1).fill(false);
  const skipStars = (state: boolean[]) => {
    for (let i = 0; i < parts.length; i++) if (state[i] && parts[i]!.startsWith('*')) state[i + 1] = true;
    return state;
  };
  reach[0] = true;
  skipStars(reach);
  for (const char of path) {
    const next = new Array<boolean>(parts.length + 1).fill(false);
    for (let i = 0; i < parts.length; i++) {
      if (!reach[i]) continue;
      const part = parts[i]!;
      if (part === '*') next[i] ||= char !== '/';
      else if (part.startsWith('**')) next[i] = true;
      else if (part === char) next[i + 1] = true;
    }
    reach = skipStars(next);
  }
  return reach[parts.length]!;
}
