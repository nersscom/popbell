/** Two small host sites, English and Chinese, and what the fake knowledge base knows about them. */
import type { Lang, Source } from '../../../src/shared/api.ts';

export interface HostPage {
  title: string;
  html: string;
  suggestions: string[];
}

const en: Record<string, HostPage> = {
  '/pricing': {
    title: 'Pricing | Northwind',
    suggestions: [
      'Which plan fits a team of five?',
      'Can I change plans later?',
      'Is there a discount for nonprofits?',
    ],
    html: `
      <h1>Pricing</h1>
      <p class="lead">One price per workspace. Change or cancel whenever you like.</p>
      <div class="cards">
        <section><h2>Starter</h2><p><b>$0</b></p><p>For one person and up to three projects. Files are kept for 30 days.</p><a class="btn ghost" href="#">Start free</a></section>
        <section><h2>Team</h2><p><b>$24</b> a month</p><p>For up to ten people. Unlimited projects, shared templates and a one-year history.</p><a class="btn" href="#">Try 14 days</a></section>
        <section><h2>Business</h2><p><b>$80</b> a month</p><p>For larger groups. Single sign-on, audit log and a named contact.</p><a class="btn ghost" href="#">Talk to us</a></section>
      </div>
      <h2>Changing plans</h2>
      <p>You can switch plans at any time. An upgrade starts <em>immediately</em> and we charge only the
         difference for the rest of the month. A downgrade starts with the next billing period.</p>
      <h2>Discounts</h2>
      <p>Schools and registered nonprofits pay half. Annual billing includes two free months.</p>`,
  },
  '/docs/refunds': {
    title: 'Refund policy | Northwind',
    suggestions: ['How long does a refund take?', 'Are annual plans refundable?'],
    html: `
      <h1>Refund policy</h1>
      <p class="lead">When you can get your money back, and how.</p>
      <h2>Monthly plans</h2>
      <p>Every first payment can be refunded within 14 days. Write to us from the address you signed up with.</p>
      <h2>Annual plans</h2>
      <p>Annual plans are refunded in full during the first 30 days. After that, we refund the
         <strong>unused months</strong>.</p>
      <h2>How long it takes</h2>
      <p>We answer within one working day. The bank then needs three to five days to return the money to your card.</p>`,
  },
};

const zh: Record<string, HostPage> = {
  '/pricing': {
    title: '价格方案 | 北风协作',
    suggestions: ['五个人的团队适合哪个方案？', '之后可以更换方案吗？', '公益组织有优惠吗？'],
    html: `
      <h1>价格方案</h1>
      <p class="lead">按工作区计费，随时可以更换或取消。</p>
      <div class="cards">
        <section><h2>入门版</h2><p><b>¥0</b></p><p>适合个人使用，最多三个项目，文件保留 30 天。</p><a class="btn ghost" href="#">免费开始</a></section>
        <section><h2>团队版</h2><p><b>¥168</b> 每月</p><p>最多十人，项目数量不限，含共享模板和一年历史记录。</p><a class="btn" href="#">试用 14 天</a></section>
        <section><h2>企业版</h2><p><b>¥560</b> 每月</p><p>适合更大的团队，含单点登录、审计日志和专属联系人。</p><a class="btn ghost" href="#">联系我们</a></section>
      </div>
      <h2>更换方案</h2>
      <p>你可以随时更换方案。升级<em>立即</em>生效，只收取当月剩余天数的差价；降级从下一个计费周期开始。</p>
      <h2>优惠</h2>
      <p>学校和已登记的公益组织享受半价。按年付费赠送两个月。</p>`,
  },
  '/docs/refunds': {
    title: '退款政策 | 北风协作',
    suggestions: ['退款多久到账？', '年付方案可以退吗？'],
    html: `
      <h1>退款政策</h1>
      <p class="lead">什么情况可以退款，以及如何申请。</p>
      <h2>月付方案</h2>
      <p>首次付款后 14 天内可以全额退款，请用注册邮箱联系我们。</p>
      <h2>年付方案</h2>
      <p>年付方案在前 30 天内可全额退款，之后按<strong>未使用的月份</strong>退还。</p>
      <h2>到账时间</h2>
      <p>我们会在一个工作日内处理，银行退回到卡上通常需要三到五天。</p>`,
  },
};

export const PAGES: Record<Lang, Record<string, HostPage>> = { en, zh };
export const SITE_NAME: Record<Lang, string> = { en: 'Northwind', zh: '北风协作' };

export interface Reply {
  text: string;
  sources: Source[];
  followups?: string[];
  answered?: boolean;
}

/** `base` is the address of the host variant, so that citations stay on it. */
export function replyTo(question: string, lang: Lang, base: string): Reply {
  const url = (path: string) => base + path;
  const isZh = lang === 'zh';
  const plans: Source = {
    n: 1,
    title: PAGES[lang]['/pricing']!.title,
    url: url('/pricing'),
    heading: isZh ? '价格方案 › 更换方案' : 'Pricing › Changing plans',
    snippet: isZh
      ? '你可以随时更换方案。升级**立即**生效，只收取当月剩余天数的差价；降级从下一个计费周期开始。'
      : 'You can switch plans at any time. An upgrade starts *immediately* and we charge only the difference for the rest of the month.',
  };
  const refunds: Source = {
    n: 2,
    title: PAGES[lang]['/docs/refunds']!.title,
    url: url('/docs/refunds'),
    heading: isZh ? '退款政策 › 年付方案' : 'Refund policy › Annual plans',
    snippet: isZh
      ? '年付方案在前 30 天内可全额退款，之后按**未使用的月份**退还。'
      : 'Annual plans are refunded in full during the first 30 days. After that, we refund the **unused months**.',
  };
  const file: Source = {
    n: 3,
    title: isZh ? '计费常见问题.pdf' : 'Billing handbook.pdf',
    url: null,
    heading: null,
    snippet: isZh
      ? '优惠与年付赠送月份可以同时使用。'
      : 'The nonprofit discount can be combined with annual billing.',
  };
  if (/mars|火星/i.test(question)) {
    return {
      text: isZh
        ? '本站资料里没有提到这一点，所以我没法确定。'
        : 'The material on this site does not cover that, so I cannot say for sure.',
      sources: [],
      answered: false,
    };
  }
  // Everything that does not fit into a line of a phone.
  if (/part number/i.test(question)) {
    const columns = ['Part', 'Voltage', 'Capacity', 'Dimensions', 'Weight', 'Delivery'];
    const row = (cells: string[]) => `| ${cells.join(' | ')} |`;
    return {
      sources: [plans],
      text: [
        `Order NW-${'4711-'.repeat(16)}XL [1]:`,
        [
          row(columns),
          row(columns.map(() => '---')),
          row(['Drum', '230 V', '15 kg', '1200 × 800 × 1500 mm', '310 kg', '6 weeks']),
        ].join('\n'),
        `\`\`\`sh\ncurl https://example.com/orders --data '{"part": "NW-4711", "count": 1, "note": "as soon as possible"}'\n\`\`\``,
      ].join('\n\n'),
    };
  }
  if (/شحن/.test(question)) {
    return {
      sources: [plans],
      text: 'نعم، يمكنك تغيير الخطة في أي وقت [1].\n\n- الترقية: تبدأ فورًا\n- التخفيض: يبدأ مع فترة الفوترة التالية\n\nThe support team also answers in English.',
    };
  }
  if (/downgrade/i.test(question)) {
    const later = {
      ...plans,
      n: 2,
      heading: 'Questions › Changing plans',
      snippet: 'A downgrade starts with the next billing period.',
    };
    return { sources: [plans, later], text: 'At any time [1], from the next billing period [2].' };
  }
  if (/compare|对比/i.test(question)) {
    return {
      sources: [plans, refunds, file],
      text: isZh
        ? '三个方案的主要差别 [1]：\n\n| 方案 | 价格 | 人数 | 历史记录 |\n|---|---|---|---|\n| 入门版 | ¥0 | 1 | 30 天 |\n| 团队版 | ¥168 | 10 | 1 年 |\n| 企业版 | ¥560 | 不限 | 不限 |\n\n公益组织可享**半价**，并能与年付优惠叠加 [3]。'
        : 'The main differences between the plans [1]:\n\n| Plan | Price | People | History |\n|---|---|---|---|\n| Starter | $0 | 1 | 30 days |\n| Team | $24 | 10 | 1 year |\n| Business | $80 | Any | Unlimited |\n\nNonprofits pay **half**, and that can be combined with annual billing [3].',
      followups: isZh ? ['升级后怎么计费？'] : ['How is an upgrade charged?'],
    };
  }
  if (/code|install|接入|代码/i.test(question)) {
    return {
      sources: [plans],
      text: isZh
        ? '在页面里加入这一行就可以 [1]：\n\n```html\n<script src="https://example.com/embed.js" async></script>\n```\n\n然后调用 `Northwind.open()` 打开面板。'
        : 'Add this line to your page [1]:\n\n```html\n<script src="https://example.com/embed.js" async></script>\n```\n\nThen call `Northwind.open()` to show the panel.',
    };
  }
  if (/long|详细/i.test(question)) {
    const steps = Array.from({ length: 12 }, (_, i) =>
      isZh
        ? `${i + 1}. 第 ${i + 1} 步：打开设置里的「计费」，核对当前方案与到期时间，再决定是否更换 [1]。`
        : `${i + 1}. Step ${i + 1}: open Billing in the settings, check the current plan and its end date, then decide whether to change it [1].`,
    );
    return {
      sources: [plans, refunds],
      text: `${isZh ? '完整步骤如下。' : 'Here are all the steps.'}\n\n${steps.join('\n')}`,
    };
  }
  return {
    sources: [plans, refunds, file],
    text: isZh
      ? '可以，随时都能更换方案 [1]。\n\n- **升级**：立即生效，只补当月剩余天数的差价\n- **降级**：从下一个计费周期开始\n\n年付方案在前 30 天内还可以全额退款，之后按未使用的月份退还 [2]。'
      : 'Yes, you can switch at any time [1].\n\n- **Upgrade**: starts right away, and you only pay the difference for the rest of the month\n- **Downgrade**: starts with the next billing period\n\nAnnual plans can also be refunded in full during the first 30 days. After that, unused months are refunded [2].',
    followups: isZh
      ? ['升级后怎么计费？', '退款多久到账？']
      : ['How is an upgrade charged?', 'How long does a refund take?'],
  };
}
