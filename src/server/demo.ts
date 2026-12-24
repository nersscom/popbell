/** The demo sites: a fictional coffee roaster whose pages ship in publicDir/demo, in English and in Chinese. */
import type { OwnSite } from './seed.ts';

const DEMO_EN: OwnSite = {
  id: 'demo-en',
  name: 'Gulu Roast (demo)',
  path: '/demo/',
  dir: 'demo',
  // Its own pages only: /demo/zh/ belongs to the Chinese site.
  owns: (pathname) => /^\/demo(?!\/zh(\/|$))(\/|$)/.test(pathname),
  settings: {
    appearance: {
      title: 'Gulu Roast assistant',
      subtitle: 'Demo site, made-up content',
      accent: '#c2410c',
    },
    behavior: {
      autoLearn: false,
      instructions:
        'Gulu Roast is a fictional maker of home coffee roasters. Answer only from what this website says, briefly and plainly.',
      handoff: {
        enabled: true,
        text: 'Support replies on weekdays from 10 a.m. to 6 p.m. Pacific Time at help@gulu.example (a demo address).',
      },
      starters: [
        'How do the G1 and G2 differ?',
        'How long is the warranty?',
        'Can I return an opened machine?',
      ],
      pinned: [
        {
          pattern: '/demo',
          questions: [
            'How do the G1 and G2 differ?',
            'How do I roast my first batch?',
            'How much is shipping?',
          ],
        },
        {
          pattern: '/demo/product*',
          questions: [
            'How do the two roasters differ?',
            'How much can the G2 roast at once?',
            'Which one is quieter?',
          ],
        },
        {
          pattern: '/demo/pricing*',
          questions: [
            'How do I pause a subscription?',
            'What is in the G2 bundle?',
            'How often do I change the filter?',
          ],
        },
        {
          pattern: '/demo/guide*',
          questions: [
            'How long does it take to roast 200 g?',
            'What if it stops partway through a roast?',
            'How often should I clean it?',
          ],
        },
        {
          pattern: '/demo/shipping*',
          questions: [
            'Can I return an opened machine?',
            'How long is the warranty?',
            'How much is shipping to Alaska?',
          ],
        },
        {
          pattern: '/demo/about*',
          questions: ['How do you choose green beans?', 'How do I contact support?'],
        },
      ],
    },
  },
  questions: {
    'index.html': ['How do light, medium and dark roasts differ?', 'What order total ships free?'],
    'product.html': [
      'Does the G2 filter smoke?',
      'What comes in the box with the G1?',
      'How much does each roaster weigh?',
    ],
    'pricing.html': [
      'How much is the yearly plan?',
      'What is in the G1 starter bundle?',
      'How much are green beans by the bag?',
    ],
    'guide.html': [
      'Does the G2 need preheating?',
      'What if my beans roast unevenly?',
      'What does error code E2 mean?',
    ],
    'shipping.html': [
      'Can I return opened green beans?',
      'What does the warranty not cover?',
      'How do I request a repair?',
    ],
    'about.html': ['What is the support email?', 'How much moisture may green beans have?'],
  },
  faqs: [
    {
      question: 'How do the G1 and G2 differ?',
      variants: [
        'How do the two roasters differ',
        'What is the difference between the G1 and the G2',
        'Which roaster should I choose',
        'Should I buy the G1 or the G2',
      ],
      answer:
        '- **G1**, $129: heats with hot air, 60–120 g per batch, three presets. Enough for about 200 g of coffee a week.\n- **G2**, $349: heats a drum, 100–250 g per batch, records the temperature curve on your phone. It has a smoke filter and is quieter.',
      from: {
        file: 'product.html',
        heading: 'The G1 and the G2',
        quote:
          'They differ mainly in three ways: how much they roast at once, how they heat, and whether they can record a curve and repeat it.',
      },
    },
    {
      question: 'How much do the roasters cost?',
      variants: [
        'How much is the G1',
        'How much is the G2',
        'What does the G1 cost',
        'What does the G2 cost',
        'What do the machines cost',
      ],
      answer: 'The **G1** costs $129, the **G2** $349.',
      from: { file: 'product.html', heading: 'Specifications', quote: 'Price | $129 | $349' },
    },
    {
      question: 'Which one is quieter?',
      variants: [
        'How noisy is it',
        'How loud is it',
        'How loud is the G1',
        'How loud is the G2',
        'Is it noisy',
      ],
      answer: 'The **G2**, with about 58 dB while it runs. The G1 has about 68 dB.',
      from: {
        file: 'product.html',
        heading: 'Specifications',
        quote: 'Noise while running | About 68 dB | About 58 dB',
      },
    },
    {
      question: 'How long is the warranty?',
      variants: [
        'What is the warranty',
        'What is the warranty period',
        'How many years of warranty',
        'How long is a broken machine covered',
      ],
      answer:
        'Counted from the day of delivery: the **G1** is covered for 1 year. The **G2** is covered for 2 years, and its heating element and motor for 3 years. Water damage, drops, taking the machine apart and consumables are not covered.',
      from: {
        file: 'shipping.html',
        heading: 'Warranty period and coverage',
        quote: 'G2 drum | 2 years | 3 years',
      },
    },
    {
      question: 'Can I return an opened machine?',
      variants: [
        'What is the return policy',
        'What is your return policy',
        'Can I return the roaster',
        'How do I return a machine',
        'Can I send it back after opening the box',
        'Is an unboxed roaster returnable',
        'What is the return window',
      ],
      answer:
        'If the machine is unboxed but was **never powered on**, and all parts and packaging are there, you can return it for any reason within 7 days of delivery. You pay return shipping. Once it has roasted beans it cannot be returned without a fault. A functional fault within 30 days gets a replacement or refund. Opened green beans cannot be returned unless defective.',
      from: {
        file: 'shipping.html',
        heading: 'Returns and replacements',
        quote: 'Machine unboxed but never powered on, with all parts and packaging',
      },
    },
    {
      question: 'How much is shipping, and how long does it take?',
      variants: [
        'How much is shipping',
        'How much is shipping to Alaska',
        'How long does shipping take',
        'How long does delivery take',
        'Is shipping free',
        'When will my order ship',
        'When will my order arrive',
        'Do you ship to Canada',
        'Delivery time',
      ],
      answer:
        'Orders of $50 or more ship free, otherwise $6. Alaska and Hawaii cost $10 extra. In-stock orders leave within 48 hours of payment and arrive in 2–4 days in most places, or 5–7 days in Alaska and Hawaii. We ship within the United States and Canada only.',
      from: {
        file: 'shipping.html',
        heading: 'Rates and delivery times',
        quote: 'Most of the US and Canada | Free on orders of $50 or more, otherwise $6 | 2–4 days',
      },
    },
    {
      question: 'How long does it take to roast 200 g?',
      variants: ['How long does a roast take', 'How long does it take to roast coffee'],
      answer:
        'In the G2, 200 g take about 9 minutes 30 seconds for a light roast, 11 minutes for a medium and 13 minutes for a dark one. The G1 takes at most 120 g per batch, so there you roast 200 g in two batches.',
      from: {
        file: 'guide.html',
        heading: 'How long a roast takes',
        quote:
          'with 200 g in the G2, a light roast takes about 9 minutes 30 seconds, a medium roast about 11 minutes and a dark roast about 13 minutes.',
      },
    },
    {
      question: 'How often should I clean it?',
      variants: ['How do I clean it', 'How do I clean the roaster', 'How often should I clean the roaster'],
      answer:
        'After every batch, empty the chaff from the collector cup or drawer. Wipe the glass chamber of the G1 every 5 batches with a damp cloth. Brush out the drum and the cooling tray of the G2 every 10 batches, and replace its carbon filter every 40. Never wash the base unit with water.',
      from: {
        file: 'guide.html',
        heading: 'Cleaning and care',
        quote: 'After every batch, empty the chaff from the collector cup or drawer.',
      },
    },
    {
      question: 'How do I contact a person?',
      variants: [
        'Customer service phone number',
        'Do you have a phone number',
        'Talk to a human',
        'Contact support',
        'How do I contact support',
      ],
      answer:
        'Email help@gulu.example. We reply on weekdays from 10 a.m. to 6 p.m. Pacific Time. This is a demo address, so no one will receive your message.',
    },
  ],
};

const DEMO_ZH: OwnSite = {
  id: 'demo',
  name: '咕噜焙（演示）',
  path: '/demo/zh/',
  dir: 'demo/zh',
  // Everything below /demo, so that pages of earlier releases at the old addresses are removed.
  owns: (pathname) => pathname.startsWith('/demo'),
  settings: {
    appearance: { title: '咕噜焙助手', subtitle: '演示站点，内容虚构', accent: '#c2410c' },
    behavior: {
      // Everything the demo knows is seeded here, so visitors cannot make the server fetch anything.
      autoLearn: false,
      instructions: '咕噜焙是一家虚构的家用咖啡烘焙机公司。只根据本站内容回答，语气简短、直接。',
      handoff: {
        enabled: true,
        text: '客服工作日 10:00–18:00 回复，邮箱 help@gulu.example（演示地址）。',
      },
      starters: ['G1 和 G2 有什么区别？', '保修多久？', '拆封了还能退吗？'],
      pinned: [
        { pattern: '/demo/zh', questions: ['G1 和 G2 有什么区别？', '第一锅怎么烘？', '运费怎么算？'] },
        {
          pattern: '/demo/zh/product*',
          questions: ['两款有什么区别？', 'G2 一锅最多烘多少？', '哪一款噪音小？'],
        },
        {
          pattern: '/demo/zh/pricing*',
          questions: ['订阅怎么暂停？', '进阶套装里有什么？', '滤芯多久换一次？'],
        },
        {
          pattern: '/demo/zh/guide*',
          questions: ['烘 200 克要几分钟？', '烘到一半停机了怎么办？', '多久清洁一次？'],
        },
        { pattern: '/demo/zh/shipping*', questions: ['拆封了还能退吗？', '保修多久？', '新疆运费多少？'] },
        { pattern: '/demo/zh/about*', questions: ['生豆是怎么挑的？', '怎么联系客服？'] },
      ],
    },
  },
  questions: {
    'index.html': ['浅烘、中烘、深烘差在哪？', '订单多少钱包邮？'],
    'product.html': ['G2 有滤烟功能吗？', 'G1 的箱子里有什么？', '两款机器分别多重？'],
    'pricing.html': ['年订多少钱？', 'G1 入门套装包含什么？', '单买生豆多少钱？'],
    'guide.html': ['G2 需要预热吗？', '豆子烘得不均匀怎么办？', '故障代码 E2 是什么？'],
    'shipping.html': ['生豆拆封了能退吗？', '哪些情况不保修？', '怎么报修？'],
    'about.html': ['客服邮箱是什么？', '生豆含水率有什么要求？'],
  },
  faqs: [
    {
      question: 'G1 和 G2 有什么区别？',
      variants: ['两款有什么区别', '两款机器有什么不同', '该选 G1 还是 G2', '哪一款适合我'],
      answer:
        '- **G1** ¥899：热风加热，每锅 60–120 g，浅、中、深三档预设。每周喝 200 g 左右够用。\n- **G2** ¥2,399：滚筒加热，每锅 100–250 g，手机上能记录温度曲线，带滤烟，噪音也小一些。',
      from: {
        file: 'product.html',
        heading: 'G1 小炉与 G2 滚筒',
        quote: '两款的区别主要在三处：一锅的量、加热方式，以及能不能记录和复刻曲线。',
      },
    },
    {
      question: '机器多少钱？',
      variants: ['G1 多少钱', 'G2 多少钱', 'G1 什么价格', 'G2 什么价格', '烘焙机多少钱'],
      answer: '**G1** 小炉 ¥899，**G2** 滚筒 ¥2,399。',
      from: { file: 'product.html', heading: '技术参数', quote: '价格 | ¥899 | ¥2,399' },
    },
    {
      question: '哪一款噪音小？',
      variants: ['噪音大吗', '声音大吗', 'G1 噪音大吗', 'G2 噪音大吗'],
      answer: '**G2**，工作时约 58 dB。G1 约 68 dB。',
      from: { file: 'product.html', heading: '技术参数', quote: '工作噪音 | 约 68 dB | 约 58 dB' },
    },
    {
      question: '保修多久？',
      variants: ['保修期多长', '保修几年', '质保几年', '机器坏了管修多久'],
      answer:
        '从签收日算起：**G1** 整机保修 1 年；**G2** 整机 2 年，加热管与电机 3 年。进水、摔碰、自行拆机和耗材不在保修范围内。',
      from: { file: 'shipping.html', heading: '保修期与范围', quote: 'G2 滚筒 | 2 年 | 3 年' },
    },
    {
      question: '拆封了还能退吗？',
      variants: [
        '可以退货吗',
        '能退货吗',
        '怎么退货',
        '退货政策是什么',
        '打开包装了可以退货吗',
        '拆了箱还能不能退',
        '七天无理由怎么算',
      ],
      answer:
        '机器拆了封但**没有通电**、配件和包装齐全，签收 7 天内可以无理由退货，退回运费自付。通电烘过豆就不支持无理由退货；30 天内出现性能故障可换新或退货。已拆封的生豆不退。',
      from: {
        file: 'shipping.html',
        heading: '退货和换货条件',
        quote: '机器拆了封但没有通电，配件和包装齐全 | 签收 7 天内可无理由退货',
      },
    },
    {
      question: '运费怎么算，几天能到？',
      variants: [
        '运费多少',
        '运费怎么算',
        '新疆运费多少',
        '包邮吗',
        '几天能到',
        '多久发货',
        '什么时候发货',
        '多久能收到',
      ],
      answer:
        '订单满 ¥299 包邮，否则 ¥12；新疆、西藏另加 ¥20。现货付款后 48 小时内发出，大部分地区 2–4 天到，新疆、西藏 5–7 天。目前只发中国大陆。',
      from: {
        file: 'shipping.html',
        heading: '运费与时效',
        quote: '大部分省市 | 满 ¥299 包邮，否则 ¥12 | 2–4 天',
      },
    },
    {
      question: '烘 200 克要几分钟？',
      variants: ['烘一锅要多久', '一锅要几分钟', '烘 200 克要多久'],
      answer:
        '用 G2 烘 200 克：浅烘约 9 分 30 秒，中烘约 11 分钟，深烘约 13 分钟。G1 每锅最多 120 克，200 克要分两锅。',
      from: {
        file: 'guide.html',
        heading: '烘多久',
        quote: '例如用 G2 烘 200 克生豆：浅烘约 9 分 30 秒，中烘约 11 分钟，深烘约 13 分钟。',
      },
    },
    {
      question: '多久清洁一次？',
      variants: ['怎么清洁', '怎么清洗', '机器怎么清洗', '机器怎么清洁'],
      answer:
        '每一锅之后倒掉收集杯或抽屉里的银皮。G1 每 5 锅用湿布擦一次玻璃腔内壁；G2 每 10 锅刷一次滚筒和冷却盘，每 40 锅换一次活性炭滤芯。主机不能水洗。',
      from: {
        file: 'guide.html',
        heading: '清洁与保养',
        quote: '每一锅之后：倒掉银皮收集杯或抽屉里的银皮，银皮堆积可能起火。',
      },
    },
    {
      question: '怎么联系人工客服？',
      variants: ['客服电话', '找人工', '联系方式', '怎么联系客服', '客服邮箱是什么'],
      answer: '发邮件到 help@gulu.example，工作日 10:00–18:00 回复（这是演示地址，不会有人收信）。',
    },
  ],
};

export const DEMOS = [DEMO_EN, DEMO_ZH];
