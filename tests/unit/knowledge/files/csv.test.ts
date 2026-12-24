import { describe, expect, it } from 'vitest';
import { readFile } from '../../../../src/server/knowledge/decode.ts';

const read = async (data: string | Uint8Array, name = 'a.csv') =>
  (await readFile(name, typeof data === 'string' ? Buffer.from(data) : data)).parts.join('\n\n');
const TABLE = '| 型号 | 价格 |\n| --- | --- |\n| A-1 | 20 |\n| B-2 | 35 |';

describe('CSV files', () => {
  it.each([
    ['commas', '型号,价格\nA-1,20\nB-2,35\n'],
    ['semicolons, as Excel writes them in Europe', '型号;价格\r\nA-1;20\r\nB-2;35'],
    ['tabs', '型号\t价格\nA-1\t20\nB-2\t35'],
    ['a named delimiter and a byte order mark', '\ufeffsep=|\r\n型号|价格\r\nA-1|20\r\nB-2|35'],
    ['line ends from an old Mac', '型号,价格\rA-1,20\rB-2,35\r'],
  ])('reads %s', async (_, text) => {
    expect(await read(text)).toBe(TABLE);
  });

  it('takes no comma of a price or a sentence for a separator', async () => {
    expect(await read('Kessel;12,50\nTopf;8,90')).toBe('- Kessel: 12,50\n- Topf: 8,90');
    expect(await read('Rope, 5\nCord, 7|8')).toBe('- Rope: 5\n- Cord: 7｜8');
  });

  it('reads the encodings that Excel uses in China', async () => {
    // "型号,价格" and "货架,20" in GB18030.
    const gb = [
      0xd0, 0xcd, 0xba, 0xc5, 0x2c, 0xbc, 0xdb, 0xb8, 0xf1, 0x0a, 0xbb, 0xf5, 0xbc, 0xdc, 0x2c, 0x32, 0x30,
    ];
    const table = '| 型号 | 价格 |\n| --- | --- |\n| 货架 | 20 |';
    expect(await read(Uint8Array.from(gb))).toBe(table);
    expect(await read(Buffer.from('\ufeff型号\t价格\n货架\t20', 'utf16le'), 'a.tsv')).toBe(table);
  });

  it('keeps delimiters, quotes and line breaks inside quotes', async () => {
    expect(await read('名称,说明\n"货架, 大","他说""好""\n第二行"\n5" 管,无\n')).toBe(
      '| 名称 | 说明 |\n| --- | --- |\n| 货架, 大 | 他说"好" 第二行 |\n| 5" 管 | 无 |',
    );
  });

  it('does not let a cell break out of the table', async () => {
    const text = await read('a,b\nx | y,# z\n');
    expect(text.split('\n')).toHaveLength(3);
    expect(text).toContain('| x ｜ y | # z |');
  });

  it.each([
    ['an open quote', `a,b\n"${'x,'.repeat(200_000)}`],
    ['only quotes', '"'.repeat(400_000)],
    ['only delimiters', ','.repeat(400_000)],
    ['only line ends', `a,b\n${'\n'.repeat(400_000)}`],
  ])('does not stall on %s', async (_, text) => {
    const started = performance.now();
    await read(text).catch((err) => expect(err.status).toBe(400));
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('says when a row is too wide to keep', async () => {
    const wide = (cells: number) => readFile('a.csv', Buffer.from(Array(cells).fill('x').join(',')));
    expect((await wide(256)).problem).toBeNull();
    expect((await wide(257)).problem).toBe('cut');
  });

  it('refuses a program that is called .csv', async () => {
    await expect(read(Buffer.from([0x4d, 0x5a, 0, 0, 3]))).rejects.toMatchObject({
      extra: { problem: 'mismatch' },
    });
  });
});
