import { describe, expect, it } from 'vitest';
import { evidenceFor, pinpoint } from '../../../src/server/chat/evidence.ts';
import { cpuTime } from '../cpu.ts';

const ROASTING = `时间表

一锅要几分钟，取决于机型、生豆量和烘焙度。例如用 G2 烘 200 克生豆：浅烘约 9 分 30 秒，中烘约 11 分钟，深烘约 13 分钟。

室温 20–25 ℃、220 V 下的参考时间（分:秒，不含预热和冷却）

机型 · 生豆量 | 浅烘 | 中烘 | 深烘
G1 · 120 g | 8:00 | 9:30 | 11:00
G2 · 100 g | 8:00 | 9:00 | 11:00
G2 · 200 g | 9:30 | 11:00 | 13:00
G2 · 250 g | 11:00 | 12:30 | 15:00

G1 每锅最多 120 g，想要 200 g 熟豆请分两锅烘。冬天室温低于 10 ℃ 时，时间大约多 1–2 分钟。`;

const RETURNS = `签收后 7 天内，没有通电、配件和包装齐全的机器可以无理由退货，运费自付。通电烘过豆的机器不支持无理由退货。30 天内出现性能故障，可以换新或退货，运费由我们承担。

- 生豆拆封后不退。
- 礼品卡不退。
- 定制刻字的机器不退。`;

describe('what an answer rests on', () => {
  it('is the sentence that says it, not every row about the same model', () => {
    const answer =
      'G2 烘 200 g 生豆的时间：\n\n- 浅烘：9 分 30 秒\n- 中烘：11 分钟\n- 深烘：13 分钟 [1]\n\n冬天室温低于 10 ℃ 时，大约多 1–2 分钟 [1]。';
    expect(evidenceFor(answer, 1, [ROASTING])?.split('\n')).toEqual([
      '例如用 G2 烘 200 克生豆：浅烘约 9 分 30 秒，中烘约 11 分钟，深烘约 13 分钟。',
      '冬天室温低于 10 ℃ 时，时间大约多 1–2 分钟。',
    ]);
  });

  it('is the one row of a table that fits', () => {
    const table = ROASTING.slice(ROASTING.indexOf('机型 ·'), ROASTING.indexOf('\n\nG1 每锅'));
    expect(evidenceFor('G2 烘 200 g，浅烘 9 分 30 秒，中烘 11 分钟，深烘 13 分钟 [1]。', 1, [table])).toBe(
      'G2 · 200 g | 9:30 | 11:00 | 13:00',
    );
  });

  it('is told apart by the number behind each statement', () => {
    const answer = '机器没通电，7 天内可以无理由退货 [1]。生豆拆封后不退 [2]。';
    expect(evidenceFor(answer, 1, [RETURNS])).toBe(
      '签收后 7 天内，没有通电、配件和包装齐全的机器可以无理由退货，运费自付。',
    );
    expect(evidenceFor(answer, 2, [RETURNS])).toBe('- 生豆拆封后不退。');
  });

  it('covers a list below the mark, and both halves of a sentence', () => {
    const answer =
      '看机器的状态 [1]：\n\n- 没有通电，配件齐全：7 天内无理由退货\n- 通电烘过豆：不支持无理由退货';
    expect(evidenceFor(answer, 1, [RETURNS])).toBe(
      '签收后 7 天内，没有通电、配件和包装齐全的机器可以无理由退货，运费自付。通电烘过豆的机器不支持无理由退货。',
    );
    const table = '机型 | 整机 | 电机\nG1 小炉 | 1 年 | 1 年\nG2 滚筒 | 2 年 | 3 年\nG3 商用 | 5 年 | 5 年';
    expect(evidenceFor('G1 整机 1 年；G2 整机 2 年，电机 3 年 [1]。', 1, [table])).toBe(
      'G1 小炉 | 1 年 | 1 年\nG2 滚筒 | 2 年 | 3 年',
    );
  });

  it('does not take the number in a name for an amount', () => {
    const table = '参数 | G1 | G2\n工作噪音 | 约 68 dB | 约 58 dB\n整机保修 | 1 年 | 2 年';
    expect(evidenceFor('G1 工作噪音约 68 dB，G2 约 58 dB [1]。', 1, [table])).toBe(
      '工作噪音 | 约 68 dB | 约 58 dB',
    );
  });

  it('is found across languages by its numbers', () => {
    const answer = 'Roasting 200 g takes 9 min 30 s (light) to 13 min (dark) [1].';
    expect(evidenceFor(answer, 1, [ROASTING])).toMatch(/200/);
  });

  it('is the row with the price for a sum, and ignores accents', () => {
    const table =
      'Roaster | G1 | G2\nPrice | $129 | $349\nWeight | 5.3 lb | 17.2 lb\n\nWe ship within the United States and Canada.';
    expect(evidenceFor('Two G1 roasters cost $258 [1].', 1, [table])).toBe('Price | $129 | $349');
    expect(evidenceFor('Solo enviamos a Canadá [1].', 1, [table])).toBe(
      'We ship within the United States and Canada.',
    );
  });

  it('is nothing when no sentence stands out', () => {
    expect(evidenceFor('可以。[1]', 1, [RETURNS])).toBeNull();
    expect(evidenceFor('运费自付 [2]。', 1, [RETURNS])).toBeNull();
    expect(evidenceFor('我们在杭州有一家门店 [1]。', 1, [RETURNS])).toBeNull();
    expect(evidenceFor('', 1, [])).toBeNull();
  });

  it('keeps what the source said before when nothing better is found', () => {
    const source = { n: 1, title: '退货', url: null, heading: null, snippet: '签收后 7 天内可以退货。' };
    expect(pinpoint('可以。[1]', [source])).toEqual([source]);
  });

  it('stays fast and short on hostile text', () => {
    const long = `${'退货 7 天。'.repeat(300)}\n${'a | 7 | 9\n'.repeat(300)}`;
    const started = cpuTime();
    const found = evidenceFor(`${'退货 7 天，9 元。'.repeat(400)}[1]`, 1, [long, long]);
    expect(cpuTime() - started).toBeLessThan(500);
    expect(found!.length).toBeLessThanOrEqual(400);
  });
});
