import { describe, expect, it } from 'vitest';
import { sseParser } from '../../../src/widget/sse.ts';

const frames = (chunks: string[]) => {
  const parse = sseParser();
  return chunks.flatMap(parse);
};

describe('sseParser', () => {
  it('returns the same frames wherever the network splits them', () => {
    const wire = ': ping\n\ndata: {"a":1}\n\ndata: {"b":"x\\ny"}\r\n\r\n: ping\n\ndata:{"c":3}\n\n';
    const whole = frames([wire]);
    expect(whole).toEqual(['{"a":1}', '{"b":"x\\ny"}', '{"c":3}']);
    for (let cut = 1; cut < wire.length; cut++) {
      expect(frames([wire.slice(0, cut), wire.slice(cut)])).toEqual(whole);
    }
    expect(frames([...wire])).toEqual(whole);
  });

  it('keeps an unfinished frame back and ignores other fields', () => {
    expect(frames(['event: x\nid: 7\ndata: 1\n'])).toEqual([]);
    expect(frames(['data: 1\ndata: 2\n\n'])).toEqual(['1\n2']);
  });
});
