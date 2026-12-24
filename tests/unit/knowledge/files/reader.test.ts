import { expect, it } from 'vitest';
import { readParts } from '../../../../src/server/knowledge/files/reader.ts';

const file = new TextEncoder().encode('型号,价格\nG1,99');

/** Notes the order in which files are finished. */
function queue() {
  const done: string[] = [];
  const read = (name: string, crawl?: AbortSignal) =>
    readParts('csv', file, { crawl }).then(
      () => done.push(name),
      () => done.push(`${name}, left`),
    );
  return { done, read };
}

it('reads what a person has uploaded before what a crawl has found', async () => {
  const { done, read } = queue();
  const crawl = new AbortController().signal;
  await Promise.all([read('first'), read('linked 1', crawl), read('linked 2', crawl), read('uploaded')]);
  expect(done).toEqual(['first', 'uploaded', 'linked 1', 'linked 2']);
});

it('forgets what waits for a crawl that has ended', async () => {
  const { done, read } = queue();
  const crawl = new AbortController();
  const all = [
    read('first'),
    read('linked 1', crawl.signal),
    read('linked 2', crawl.signal),
    read('uploaded'),
  ];
  crawl.abort();
  await Promise.all([...all, read('too late', crawl.signal)]);
  expect(done.slice(0, 3).sort()).toEqual(['linked 1, left', 'linked 2, left', 'too late, left']);
  expect(done.slice(3)).toEqual(['first', 'uploaded']);
  // The next one gets its turn as well.
  await read('last');
  expect(done.at(-1)).toBe('last');
});
