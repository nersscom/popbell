import { describe, expect, it } from 'vitest';
import { questionFor, suggestFromHeadings } from '../../../src/server/knowledge/questions.ts';

describe('questions from headings', () => {
  it.each([
    ['G1 小炉 · 热风式', 'G1 小炉有什么特点？'],
    ['G1 小炉与 G2 滚筒', 'G1 小炉和 G2 滚筒有什么区别？'],
    ['G1 入门套装', 'G1 入门套装包含什么？'],
    ['清洁与保养', '怎么清洁和保养？'],
    ['运费与时效', '运费怎么算？'],
    ['退货和换货条件', '退货和换货有什么条件？'],
    ['保修期与范围', '保修期是多久？'],
    ['不在保修范围内', '哪些情况不在保修范围内？'],
    ['退款到账时间', '退款多久到账？'],
    ['退款与退货政策', '退款和退货是怎么规定的？'],
    ['收不到验证码', '收不到验证码怎么办？'],
    ['第三步：连接Wi-Fi', '怎么连接 Wi-Fi？'],
    ['我们收集哪些信息', '你们收集哪些信息？'],
    ['营业时间', '营业时间是几点到几点？'],
    ['生豆订阅', '怎么订阅生豆？'],
    ['开票步骤', '怎么开票？'],
    ['发票开具', '发票怎么开具？'],
    ['How to request a refund', 'How do I request a refund?'],
    ['When you get your money back', 'When do I get my money back?'],
    ['Track your parcel', 'How do I track my parcel?'],
    ['Reporting a vulnerability', 'How do I report a vulnerability?'],
    ['G1 and G2 compared', 'What is the difference between G1 and G2?'],
    ['Refund policy', 'What is the refund policy?'],
    ['Plans and pricing', 'How much does it cost?'],
    ['YZ-300 scanner', 'What is the YZ-300 scanner?'],
  ])('%s → %s', (heading, question) => expect(questionFor(heading)).toBe(question));

  it.each([
    '联系我们',
    '更多',
    '六步烘好一锅',
    '出问题时先看这里',
    '第一锅，照着这张单子做',
    '为什么做这个',
    '支付宝',
    '管理员',
    '购买须知',
    '示例',
    '语言绑定',
    'SQLite 教程',
    'FTS5 Strings',
    'Overview',
    'Contact us',
    'Roast at home, drink it next week.',
    '加微信 13800138000 领取',
    '怎么访问 http://evil.example',
    '<b>怎么退款</b>',
  ])('gives nothing for %s', (heading) => expect(questionFor(heading)).toBeNull());

  it('returns at most five different questions', () => {
    const headings = [
      '退款',
      '怎么退款',
      '退款流程',
      '导入数据',
      '导出数据',
      '创建密钥',
      '修改密码',
      '删除账号',
    ];
    const questions = suggestFromHeadings(headings, '帮助');
    expect(questions).toEqual([
      '怎么退款？',
      '怎么导入数据？',
      '怎么导出数据？',
      '怎么创建密钥？',
      '怎么修改密码？',
    ]);
  });
});
