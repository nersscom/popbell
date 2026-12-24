import { describe, expect, it } from 'vitest';
import type { LlmEvent, LlmRequest } from '../../../src/server/contracts.ts';
import { complete, readJsonAnswer } from '../../../src/server/llm/complete.ts';

const REQUEST: LlmRequest = { system: '', messages: [], maxTokens: 1 };
const { signal } = new AbortController();
const speak = (...events: LlmEvent[]) => ({
  async *stream() {
    yield* events;
  },
});

describe('complete', () => {
  it('joins the pieces and passes on how it ended', async () => {
    const llm = speak(
      { type: 'text', text: 'a' },
      { type: 'text', text: '' },
      { type: 'text', text: 'b' },
      { type: 'end', tokensIn: 5, tokensOut: 2, stopReason: 'length' },
    );
    expect(await complete(llm, REQUEST, signal)).toEqual({
      text: 'ab',
      tokensIn: 5,
      tokensOut: 2,
      stopReason: 'length',
    });
  });

  it('does not take a stream without an end for a finished answer', async () => {
    expect(await complete(speak({ type: 'text', text: 'a' }), REQUEST, signal)).toMatchObject({
      stopReason: 'other',
    });
  });
});

describe('readJsonAnswer', () => {
  const value = { items: [{ q: '怎么退货？', a: 'Use `npm`:\n```sh\nnpm {x}\n```\nand "that" is [it]' }] };
  const json = JSON.stringify(value);
  const pretty = JSON.stringify(value, null, 2);

  it.each([
    ['alone', json],
    ['with a byte order mark and blank lines', `\ufeff\n\n${pretty}\n\n`],
    ['in a code block', `\`\`\`json\n${pretty}\n\`\`\``],
    ['in a code block that is never closed', `\`\`\`json\n${pretty}`],
    ['in a sentence', `好的，结果如下：${json} 希望有帮助。`],
    ['after a citation and a placeholder', `See [1] and {name}, [note: draft]:\n${pretty}\nDone [2].`],
    ['next to a smaller example', `Like {"items": []}. Here it is:\n${json}`],
    ['with a comma after the last item', json.replace(/\}\]\}$/, '},]\n,}')],
    ['with line breaks inside of a string', json.replaceAll('\\n', '\n')],
  ])('finds the value %s', (_name, text) => {
    expect(readJsonAnswer(text)).toEqual(value);
  });

  it('reads a list', () => {
    expect(readJsonAnswer('Result: [{"a":1},{"a":2}]')).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it.each([
    ['no JSON', 'I cannot help with that.'],
    ['nothing', ''],
    ['a bare string', '"text"'],
    ['a number', '42'],
    ['brackets of a sentence', 'Use {name} [optional].'],
    ['a value that was cut off', pretty.slice(0, -12)],
    ['a list cut off after complete items', '{"items":[{"a":1},{"a":2},{"a"'],
    ['a value cut off inside of a string', '{"a":"never clos'],
    ['a broken value with intact parts', '{"items":[{"a":1},{"a":"he said "no" twice"}]}'],
  ])('gives nothing for %s', (_name, text) => {
    expect(readJsonAnswer(text)).toBeUndefined();
  });

  it('stays fast with huge and hostile answers', () => {
    const big = { rows: Array.from({ length: 40_000 }, (_, i) => ({ id: i, text: '一段"引用"文字\n' })) };
    expect(readJsonAnswer(`\`\`\`json\n${JSON.stringify(big)}\n\`\`\``)).toEqual(big);
    const started = performance.now();
    const size = 500_000;
    for (const text of [
      `{"a":1${' \n'.repeat(size)}`,
      `\`\`\`\n${'\n'.repeat(size)}`,
      '['.repeat(size),
      '{"a":'.repeat(size / 5),
      '{ '.repeat(size),
      '{"a":"\\'.repeat(size / 7),
      `{"a":[1${','.repeat(size)}]}`,
    ])
      expect(readJsonAnswer(text)).toBeUndefined();
    // A quadratic reading would take minutes.
    expect(performance.now() - started).toBeLessThan(10_000);
  });
});
