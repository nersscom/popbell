import { describe, expect, it } from 'vitest';
import { AnswerParser } from '../../../src/server/chat/sentinels.ts';

/** Feeds the text in pieces of `size` characters and records everything a visitor would have seen. */
function read(text: string, size: number, sources = 3) {
  const parser = new AnswerParser(sources);
  const pieces: string[] = [];
  for (let i = 0; i < text.length; i += size) pieces.push(parser.push(text.slice(i, i + size)));
  pieces.push(parser.end());
  return { parser, pieces, shown: pieces.join('') };
}

function everySize(text: string, check: (result: ReturnType<typeof read>) => void, sources = 3) {
  for (let size = 1; size <= text.length; size++) check(read(text, size, sources));
}

describe('markers', () => {
  it('cuts out follow-ups wherever the stream is split', () => {
    everySize(
      '支持 7 天退货 [1]。\n\n<<FOLLOWUPS>>\n- 运费谁出？\n2. **多久到账**？\n7 天从哪天算？\n',
      ({ shown, parser, pieces }) => {
        expect(shown).toBe('支持 7 天退货 [1]。');
        expect(parser.followups()).toEqual(['运费谁出？', '多久到账？', '7 天从哪天算？']);
        expect(pieces.some((piece) => piece.includes('<'))).toBe(false);
      },
    );
  });

  it('recognises a missing answer and off-topic requests at the start', () => {
    everySize('<<NO_ANSWER>>\n\n资料里没有提到。', ({ shown, parser }) => {
      expect(shown).toBe('资料里没有提到。');
      expect(parser.answered).toBe(false);
    });
    everySize('<<OFF_TOPIC>> 我只回答本站问题。', ({ shown, parser }) => {
      expect(shown).toBe('我只回答本站问题。');
      expect([parser.answered, parser.offTopic]).toEqual([true, true]);
    });
  });

  it.each(['<NO_ANSWER>x', '<< no answer >>x', '<<<NO-ANSWER>>>x', '**<<NO_ANSWER>>**x'])(
    'accepts the spelling %s',
    (text) => {
      everySize(text, ({ shown, parser }) => {
        expect(parser.answered).toBe(false);
        expect(shown.replaceAll('*', '')).toBe('x');
      });
    },
  );

  it('drops a marker that was cut off by the end of the stream', () => {
    for (const cut of ['<<', '<<F', '<<FOLLOWUPS', '<<FOLLOWUPS>', '<<NO_ANS']) {
      everySize(`答案。\n${cut}`, ({ shown }) => expect(shown).toBe('答案。'));
    }
  });

  it('leaves other angle brackets alone', () => {
    const text = '当 a < b 且 <div> 为空时，x << 2 <no> 也行 <';
    everySize(text, ({ shown }) => expect(shown).toBe(text));
  });
});

describe('citations', () => {
  it('normalises spellings and removes numbers without a source', () => {
    everySize(
      '甲[1]，乙 [2, 3]，丙【1】，丁 [9]。戊[^2] [1](https://x.test/a) 己[1][7][3]',
      ({ shown, parser }) => {
        expect(shown).toBe('甲[1]，乙 [2][3]，丙[1]，丁。戊[2] [1] 己[1][3]');
        expect(parser.cited).toEqual([1, 2, 3]);
      },
    );
  });

  it('removes the mark for what a person said', () => {
    everySize('可以退 [staff]。另见[staff](https://a.cn)和 [stairs]', ({ shown }) => {
      expect(shown).toBe('可以退。另见[staff](https://a.cn)和 [stairs]');
    });
  });

  it('numbers sources by first appearance', () => {
    everySize('甲 [3]，乙 [1, 3]。丙 [9] [2]', ({ shown, parser }) => {
      expect(shown).toBe('甲 [1]，乙 [2][1]。丙 [3]');
      expect(parser.cited).toEqual([3, 1, 2]);
    });
  });

  it('cites nothing when it says that nothing was found', () => {
    everySize('<<NO_ANSWER>> 资料没有提到 [1]。', ({ shown }) => expect(shown).toBe('资料没有提到。'));
  });

  it('keeps the source of what a second sentence names instead', () => {
    everySize(
      '<<NO_ANSWER>> We do not mention version 2.5 [1]. We ship to Canada [2].',
      ({ shown, parser }) => {
        expect(shown).toBe('We do not mention version 2.5. We ship to Canada [1].');
        expect(parser.cited).toEqual([2]);
      },
    );
  });

  it('keeps links, brackets and code as written', () => {
    const text = '见 [文档](https://a.test) 或 [可选]。`a[9]`\n```js\nb[8] = c[7]\n```\n完 [1]';
    everySize(text, ({ shown }) => expect(shown).toBe(text));
  });

  it('removes every citation when there are no sources', () => {
    everySize('好 [1]。', ({ shown }) => expect(shown).toBe('好。'), 0);
  });
});

it('shows text as early as possible', () => {
  const parser = new AnswerParser(2);
  expect(parser.push('可以退')).toBe('可以退');
  expect(parser.push('款 [')).toBe('款');
  expect(parser.push('1')).toBe('');
  expect(parser.push(']，')).toBe(' [1]，');
});
