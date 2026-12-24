import { expect, it } from 'vitest';
import { createLogger } from '../../../src/server/log.ts';

it('writes one line without characters that a terminal acts on', () => {
  const lines: string[] = [];
  const log = createLogger((line) => lines.push(line));
  log.warn('Not read', {
    url: 'https://example.com/a',
    error: 'a\u001b[2J\u009b1m\u202e\nb',
    status: 404,
    none: undefined,
  });
  expect(lines).toHaveLength(1);
  expect(lines[0]).not.toMatch(/\p{C}/u);
  expect(lines[0]).toMatch(/ warn {2}Not read url=https:\/\/example\.com\/a error=".+b" status=404$/);
});

it('never writes an API key, wherever it came from', () => {
  const lines: string[] = [];
  const log = createLogger((line) => lines.push(line));
  const key = `popbell_${'3k9d'.repeat(13)}`;
  log.error(`Failed for ${key}`, {
    path: `/admin/api/${key}`,
    error: `a "b" ${key.toUpperCase()}\n`,
    [key]: 1,
  });
  expect(lines[0]).not.toMatch(/3k9d/i);
  expect(lines[0]).toContain('path=/admin/api/popbell_…');
});
