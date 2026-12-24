import { describe, expect, it } from 'vitest';
import { readFile } from '../../../../src/server/knowledge/decode.ts';
import { docx, line, listed, p, pptx, run, shape, styled, tbl, tc, xlsx, zip } from '../fixtures/office.ts';

const read = async (name: string, data: Uint8Array) => {
  const { title, parts, problem } = await readFile(name, data);
  return { title, text: parts.join('\n\n'), problem };
};
const word = async (...args: Parameters<typeof docx>) => (await read('a.docx', docx(...args))).text;
const excel = async (...args: Parameters<typeof xlsx>) => (await read('a.xlsx', xlsx(...args))).text;

const STYLES = `
  <w:style w:styleId="1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>
  <w:style w:styleId="a2"><w:name w:val="标题 2"/></w:style>
  <w:style w:styleId="own"><w:name w:val="公司标题"/><w:basedOn w:val="a2"/></w:style>
  <w:style w:styleId="TOC1"><w:name w:val="toc 1"/></w:style>`;
const level = (n: number, format: string, pattern: string) =>
  `<w:lvl w:ilvl="${n}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${pattern}"/></w:lvl>`;
const NUMBERING = `
  <w:abstractNum w:abstractNumId="0">${level(0, 'decimal', '%1.')}${level(1, 'lowerLetter', '%2)')}</w:abstractNum>
  <w:abstractNum w:abstractNumId="1">${level(0, 'bullet', '')}</w:abstractNum>
  <w:abstractNum w:abstractNumId="2">${level(0, 'chineseCountingThousand', '第%1条')}${level(1, 'decimal', '%1.%2')}</w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
  <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
  <w:num w:numId="3"><w:abstractNumId w:val="2"/></w:num>
  <w:num w:numId="4"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>`;

describe('Word files', () => {
  it('keeps headings, whatever the style is called, and leaves out the table of contents', async () => {
    const text = await word(
      [
        p('退货政策 ........ 2', styled('TOC1')),
        p('退货政策', styled('1')),
        p('签收后 7 天内可以退货。'),
        p('例外', styled('a2')),
        p('定制商品不退。'),
        p('运费', styled('own')),
        p('由买家承担。'),
        p('第三级', '<w:outlineLvl w:val="2"/>'),
      ].join(''),
      { styles: STYLES },
    );
    expect(text).toBe(
      '# 退货政策\n\n签收后 7 天内可以退货。\n\n## 例外\n\n定制商品不退。\n\n## 运费\n\n由买家承担。\n\n### 第三级',
    );
  });

  it('counts numbered paragraphs like Word does', async () => {
    const text = await word(
      [
        p('打开包装', listed(1)),
        p('检查配件', listed(1)),
        p('电源线', listed(1, 1)),
        p('说明书', listed(1, 1)),
        p('通电', listed(1)),
        p('可以水洗', listed(2)),
        p('保修期为一年。', listed(3)),
        p('人为损坏除外。', listed(3, 1)),
        p('本条款自购买之日起生效。', listed(3)),
        p('重新开始', listed(4)),
      ].join(''),
      { numbering: NUMBERING },
    );
    expect(text).toBe(
      [
        '1. 打开包装\n2. 检查配件',
        'a) 电源线',
        'b) 说明书',
        '3. 通电\n- 可以水洗',
        '第一条 保修期为一年。',
        '一.1 人为损坏除外。',
        '第二条 本条款自购买之日起生效。',
        '1. 重新开始',
      ].join('\n\n'),
    );
  });

  it('takes the current version of a text with changes, and nothing hidden', async () => {
    const text = await word(
      p(
        [
          run('保修'),
          '<w:del><w:r><w:delText>一年</w:delText></w:r></w:del>',
          `<w:ins>${run('两年')}</w:ins>`,
          run('（内部：成本 80）', '<w:vanish/>'),
          run('，原价 '),
          run('199', '<w:strike/>'),
          run(' 现价 99'),
          '<w:r><w:br/></w:r>',
          run('下一行 & <符号>'),
        ].join(''),
      ),
    );
    expect(text).toBe('保修两年，原价 ~~199~~ 现价 99\n下一行 & <符号>');
  });

  it('keeps links, footnotes and text boxes, each once', async () => {
    const box = `<w:txbxContent>${p('框里的字')}</w:txbxContent>`;
    const text = await word(
      p(
        [
          run('见'),
          `<w:hyperlink r:id="rId9">${run('官网')}</w:hyperlink>`,
          run('和'),
          '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> HYPERLINK "https://b.example/x" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>',
          run('手册'),
          '<w:r><w:fldChar w:fldCharType="end"/></w:r>',
          `<w:hyperlink r:id="rId8">${run('这里')}</w:hyperlink>`,
          '<w:r><w:footnoteReference w:id="2"/></w:r>',
          `<w:r><mc:AlternateContent><mc:Choice><w:drawing>${box}</w:drawing></mc:Choice><mc:Fallback><w:pict>${box}</w:pict></mc:Fallback></mc:AlternateContent></w:r>`,
        ].join(''),
      ),
      {
        links: {
          rId9: ['hyperlink', 'https://a.example/?a=1&amp;b=2'],
          rId8: ['hyperlink', 'javascript:alert(1)'],
        },
        footnotes: `<w:footnote w:type="separator" w:id="0">${p('---')}</w:footnote><w:footnote w:id="2">${p('不含偏远地区')}</w:footnote>`,
      },
    );
    expect(text).toBe(
      '见[官网](https://a.example/?a=1&b=2)和[手册](https://b.example/x)这里（注：不含偏远地区）\n\n框里的字',
    );
  });

  it('fills merged cells of a table and flattens what is inside', async () => {
    const text = await word(
      tbl(
        [tc('型号'), tc('规格'), tc('价格')],
        [tc('A-203', '<w:vMerge w:val="restart"/>'), tc(p('红') + p('大|号')), tc('¥199')],
        [tc('', '<w:vMerge/>'), tc('蓝'), tc('¥209')],
        [tc('A-204'), tc('停产', '<w:gridSpan w:val="2"/>')],
      ) + tbl([tc(p('只有一格') + p('其实是正文'))]),
    );
    expect(text).toBe(
      [
        '| 型号 | 规格 | 价格 |',
        '| --- | --- | --- |',
        '| A-203 | 红 大｜号 | ¥199 |',
        '| A-203 | 蓝 | ¥209 |',
        '| A-204 | 停产 | 停产 |',
        '',
        '只有一格',
        '',
        '其实是正文',
      ].join('\n'),
    );
  });

  it('takes short bold lines for headings when there are no others', async () => {
    const bold = (text: string) => p(run(text, '<w:b/>'));
    const body = bold('一、产品介绍') + p('这是一款咖啡机。') + bold('注意：') + p('请勿水洗。');
    expect(await word(body)).toBe('## 一、产品介绍\n\n这是一款咖啡机。\n\n注意：\n\n请勿水洗。');
    expect(await word(bold('全部') + bold('都是') + bold('粗体'))).not.toContain('#');
  });
});

describe('Excel files', () => {
  it('shows numbers, dates and formulas as Excel does', async () => {
    const text = await excel(
      [
        {
          name: '价格表',
          rows: [
            ['型号', '价格', '折扣', '上架', '库存', '合计', '在售'],
            [
              'A-203',
              [1299, 0],
              [0.155, 1],
              [46027, 2],
              12,
              '<c><f>B2*E2</f><v>15588</v></c>',
              '<c t="b"><v>1</v></c>',
            ],
            [
              'A-204',
              [899.5, 0],
              [0, 1],
              [46027.5, 3],
              0,
              '<c t="e"><f>1/0</f><v>#DIV/0!</v></c>',
              '<c t="inlineStr"><is><t>停售</t></is></c>',
            ],
          ],
        },
      ],
      { formats: ['"¥"#,##0.00', '0.0%', 'yyyy"年"m"月"d"日"', 'yyyy/m/d h:mm'] },
    );
    expect(text).toBe(
      [
        '## 价格表',
        '',
        '| 型号 | 价格 | 折扣 | 上架 | 库存 | 合计 | 在售 |',
        '| --- | --- | --- | --- | --- | --- | --- |',
        '| A-203 | ¥1,299.00 | 15.5% | 2026年1月5日 | 12 | 15588 | TRUE |',
        '| A-204 | ¥899.50 | 0.0% | 2026/1/5 12:00 | 0 |  | 停售 |',
      ].join('\n'),
    );
  });

  it('counts dates from 1904 when the file says so', async () => {
    const rows = [
      ['活动', '日期'],
      ['店庆', [44565, 0] as [number, number]],
    ];
    expect(await excel([{ name: 's', rows }], { formats: ['yyyy-mm-dd'], from1904: true })).toContain(
      '2026-01-05',
    );
  });

  it('finds titles, column names in two rows, labels and notes', async () => {
    const text = await excel([
      {
        name: 'Sheet1',
        merges: ['A1:D1', 'A2:A3', 'B2:B3', 'C2:D2', 'A4:D4', 'B5:B6', 'A8:D8'],
        rows: [
          ['2026 年报价'],
          ['型号', '名称', '价格'],
          [null, null, '零售价', '批发价'],
          ['咖啡机系列'],
          ['A-1', '意式机', 1999, 1599],
          ['A-2', null, 2999, 2399],
          [],
          ['以上价格含税，不含运费；偏远地区运费另计。'],
        ],
      },
    ]);
    expect(text).toBe(
      [
        '2026 年报价',
        '',
        '### 咖啡机系列',
        '',
        '| 型号 | 名称 | 价格 零售价 | 价格 批发价 |',
        '| --- | --- | --- | --- |',
        '| A-1 | 意式机 | 1999 | 1599 |',
        '| A-2 | 意式机 | 2999 | 2399 |',
        '',
        '以上价格含税，不含运费；偏远地区运费另计。',
      ].join('\n'),
    );
  });

  it('leaves out hidden sheets, rows and columns', async () => {
    const text = await excel([
      {
        name: '成本',
        state: 'hidden',
        rows: [
          ['型号', '成本'],
          ['A', 1],
        ],
      },
      {
        name: '底价',
        state: 'veryHidden',
        rows: [
          ['型号', '底价'],
          ['A', 2],
        ],
      },
      {
        name: '售价',
        columns: '<col min="2" max="2" hidden="1"/>',
        hiddenRows: [3],
        rows: [
          ['型号', '进价', '售价'],
          ['A', 10, 20],
          ['B', 30, 40],
        ],
      },
    ]);
    expect(text).toBe('## 售价\n\n| 型号 | 售价 |\n| --- | --- |\n| A | 20 |');
  });

  it('keeps the column names of a table that goes on after an empty row', async () => {
    const text = await excel([
      {
        name: '表',
        rows: [['姓名', '城市'], ['甲', '北京'], [], ['乙', '上海'], [], ['地区', '运费'], ['新疆', 20]],
      },
    ]);
    expect(text.split('\n\n')).toEqual([
      '| 姓名 | 城市 |\n| --- | --- |\n| 甲 | 北京 |',
      '| 姓名 | 城市 |\n| --- | --- |\n| 乙 | 上海 |',
      '| 地区 | 运费 |\n| --- | --- |\n| 新疆 | 20 |',
    ]);
  });

  it('names every value in a wide table', async () => {
    const head = Array.from({ length: 10 }, (_, i) => `列${i + 1}`);
    const text = await excel([
      { name: 'Sheet1', rows: [head, head.map((_, i) => (i === 4 ? null : i)), head.map((_, i) => i)] },
    ]);
    expect(text.split('\n')[0]).toBe(
      '- 列1: 0；列2: 1；列3: 2；列4: 3；列6: 5；列7: 6；列8: 7；列9: 8；列10: 9',
    );
  });

  it('says when a sheet is too wide to keep', async () => {
    const wide = (cells: number) => read('a.xlsx', xlsx([{ name: 'a', rows: [Array(cells).fill('x')] }]));
    expect((await wide(256)).problem).toBeNull();
    expect((await wide(300)).problem).toBe('cut');
  });

  it('says when formulas were never calculated', async () => {
    const rows = [
      ['型号', '价格'],
      ['A', '<c><f>1+1</f></c>'],
      ['B', 3],
    ];
    expect(await read('a.xlsx', xlsx([{ name: 's', rows }]))).toMatchObject({ problem: 'formulas' });
  });
});

describe('PowerPoint files', () => {
  it('reads the shown slides in their order, with titles, lists, tables and notes', async () => {
    const cell = (text: string, more = '') => `<a:tc${more}><a:txBody>${line(text)}</a:txBody></a:tc>`;
    const table = `<p:graphicFrame><a:graphic><a:graphicData><a:tbl><a:tr>${cell('型号')}${cell('价格')}</a:tr><a:tr>${cell('A-1')}${cell('¥99')}</a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
    const file = pptx([
      {
        shapes:
          shape(line('副标题'), 'subTitle') +
          shape(line('新品发布'), 'ctrTitle') +
          shape(line('1'), 'sldNum'),
      },
      { shapes: shape(line('内部'), 'title'), isHidden: true },
      {
        shapes:
          shape(line('卖点'), 'title') +
          shape(line('省电') + line('一级能效', '<a:pPr lvl="1"/>') + line('静音'), '') +
          `<p:grpSp>${shape(line('组合里的字'))}</p:grpSp>`,
        notes: '提醒客户看样机',
      },
      { shapes: table },
    ]);
    expect((await read('a.pptx', file)).text).toBe(
      [
        '## 新品发布',
        '副标题',
        '## 卖点',
        '- 省电\n  - 一级能效\n- 静音',
        '组合里的字',
        '备注：提醒客户看样机',
        '## 第 3 页',
        '| 型号 | 价格 |\n| --- | --- |\n| A-1 | ¥99 |',
      ].join('\n\n'),
    );
  });

  it('reads the texts of a diagram', async () => {
    const frame =
      '<p:graphicFrame><a:graphic><a:graphicData><dgm:relIds r:dm="rId5"/></a:graphicData></a:graphic></p:graphicFrame>';
    const point = (text: string) => `<dgm:pt><dgm:t>${line(text)}</dgm:t></dgm:pt>`;
    const file = pptx(
      [
        {
          shapes: shape(line('流程'), 'title') + frame,
          links: { rId5: ['diagramData', '../diagrams/data1.xml'] },
        },
      ],
      {
        'ppt/diagrams/data1.xml': `<dgm:dataModel><dgm:ptLst>${point('下单')}${point('发货')}</dgm:ptLst></dgm:dataModel>`,
      },
    );
    expect((await read('a.pptx', file)).text).toBe('## 流程\n\n- 下单\n- 发货');
  });
});

describe('files that are not what they seem', () => {
  const good = docx(p('正文内容'));

  it('reads an Office file whatever its extension says', async () => {
    expect((await read('价格.xlsx', good)).text).toBe('正文内容');
  });

  it.each([
    ['old.doc', Buffer.from('x'), 'old_office'],
    ['old.docx', Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), Buffer.alloc(600)]), 'old_office'],
    [
      'locked.docx',
      Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), Buffer.from('EncryptedPackage', 'utf16le')]),
      'encrypted',
    ],
    ['locked-parts.docx', zip({ '_rels/.rels': 'x' }, { flags: 1 }), 'encrypted'],
    ['cut-off.docx', good.subarray(0, good.length - 100), 'damaged'],
    ['text.docx', Buffer.from('just text'), 'mismatch'],
    ['tiny.docx', Buffer.from('P'), 'damaged'],
    ['archive.docx', zip({ 'photo.jpg': 'x' }), 'mismatch'],
    ['empty.docx', docx(p('')), 'empty'],
    ['photo.heic', Buffer.from('x'), 'unsupported'],
  ])('refuses %s', async (name, data, problem) => {
    await expect(readFile(name, data)).rejects.toMatchObject({ status: 400, extra: { problem } });
  });

  it('notices a changed byte', async () => {
    const file = zip({ '_rels/.rels': 'x'.repeat(50) }, { isStored: true });
    file[60]! ^= 1;
    await expect(readFile('a.docx', file)).rejects.toMatchObject({ extra: { problem: 'damaged' } });
  });
});

describe('files made to do harm', () => {
  const root = (target: string) =>
    `<Relationships><Relationship Id="r" Type="x/officeDocument" Target="${target}"/></Relationships>`;

  it('refuses a document type, and with it entities that multiply', async () => {
    const xml = `<!DOCTYPE x [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]><w:document><w:body>${p('&b;')}</w:body></w:document>`;
    const file = zip({ '_rels/.rels': root('word/document.xml'), 'word/document.xml': xml });
    await expect(readFile('a.docx', file)).rejects.toMatchObject({ extra: { problem: 'damaged' } });
  });

  it('gives up on a small file that unpacks to a huge one', async () => {
    const file = docx(p('x'.repeat(80_000_000)));
    expect(file.length).toBeLessThan(200_000);
    await expect(readFile('a.docx', file)).rejects.toMatchObject({ extra: { problem: 'too_large' } });
  });

  it('refuses elements nested thousands deep', async () => {
    const deep = docx(`${'<w:sdt>'.repeat(5000)}${'</w:sdt>'.repeat(5000)}`);
    await expect(readFile('a.docx', deep)).rejects.toMatchObject({ extra: { problem: 'damaged' } });
  });

  it('does not stop at a tag with an endless name in it', async () => {
    const attributes = `${'a'.repeat(400_000)} b=1 w:x = 'y' ${'c '.repeat(100_000)}`;
    expect(await word(`<w:p ${attributes}>${run('正文')}</w:p>`)).toBe('正文');
  });

  it('does not stop at thousands of merged cells that lie over each other', async () => {
    const rows = Array.from({ length: 500 }, (_, i) => [`型号 ${i}`, i]);
    const text = await excel([{ name: 's', merges: Array(100_000).fill('D1:IV60000'), rows }]);
    expect(text).toContain('型号 499');
  });

  it('does not repeat long names of columns without end', async () => {
    const names = Array.from({ length: 12 }, (_, i) => `${i}${'名'.repeat(5000)}`);
    const rows = Array.from({ length: 1000 }, (_, i) => names.map((_, x) => `值 ${i} ${x}`));
    const { text, problem } = await read('a.xlsx', xlsx([{ name: 's', rows: [names, ...rows] }]));
    expect(text).toHaveLength(500_000);
    expect(problem).toBe('cut');
  });

  it('never leaves the package', async () => {
    const file = zip({ '_rels/.rels': root('../../../../etc/passwd') });
    await expect(readFile('a.docx', file)).rejects.toMatchObject({ extra: { problem: 'damaged' } });
  });

  it('keeps the first part of an endless sheet and says so', async () => {
    const rows = Array.from({ length: 60_000 }, (_, i) => [`型号 ${i}`, i]);
    const { text, problem } = await read('a.xlsx', xlsx([{ name: '表', rows: [['型号', '价格'], ...rows] }]));
    expect(problem).toBe('cut');
    expect(text.length).toBeGreaterThan(300_000);
    expect(text.length).toBeLessThan(700_000);
  }, 20_000);

  it('survives cells and merges at the edge of a sheet', async () => {
    const text = await excel([
      {
        name: 's',
        merges: ['A1:XFD1048576', 'B2:A1', 'nonsense'],
        rows: [
          ['型号', '价格'],
          ['A', 1],
        ],
      },
      { name: 't', rows: [['<c r="ZZZZZZ9"><v>1</v></c>', 'x']] },
    ]);
    expect(text.length).toBeLessThan(5000);
  });
});
