/**
 * What the stand-in model answers when it is asked for JSON, or shown a picture. It prepares a knowledge base like a
 * real model would: questions from headings and tables, answers copied from the passages, and a few things that are
 * left for a person, always the same ones.
 */

export function mockJson({ schema, prompt }) {
  const fields = schema.properties ?? {};
  if (fields.questions) return fields.questions.items.properties.same ? sort(prompt) : read(prompt);
  if (fields.topics) return chooseTopics(prompt);
  if (fields.answers) return answer(prompt);
  if (fields.verdicts) return check(prompt);
  if (fields.pairs) return { pairs: [] };
  if (fields.sentence) return phrase(prompt);
  if (fields.origins) return judge(prompt);
  return {};
}

export function readImage(_prompt) {
  return [
    '[清晰]',
    '# 秋季价目表',
    '',
    '| 商品 | 规格 | 价格 |',
    '| --- | --- | --- |',
    '| 挂耳咖啡 | 10 包 | 59 元 |',
    '| 冷萃咖啡液 | 6 瓶 | 72 元 |',
    '',
    '活动时间：9 月 1 日至 10 月 31 日。',
  ].join('\n');
}

const isChinese = (text) => /[\u3400-\u9fff]/.test(text);
const lastPart = (heading) => heading.split('›').at(-1).trim();
const isRow = (line) => / \| |^\s*\|/.test(line);
/** The first cell of a head is often empty: "| G1 | G2" has three. */
const cellsOf = (row) =>
  row
    .replace(/^\s*\|(.*)\|\s*$/, '$1')
    .split('|')
    .map((cell) => cell.trim());

// ------------------------------------------------------------- reading

function read(prompt) {
  if (prompt.startsWith('{')) return { questions: overlooked(JSON.parse(prompt)) };
  const limit = Number(/At most (\d+)/.exec(prompt)?.[1] ?? 10);
  const [, title = '', text = ''] = /<page title="([^"]*)">\n([\s\S]*)\n<\/page>/.exec(prompt) ?? [];
  const zh = isChinese(text);
  const topic = title
    .split(/[·|—-]/)[0]
    .trim()
    .slice(0, 12);
  const questions = [];
  const add = (name, importance) => {
    const isAsked = /[?？]$/.test(name);
    questions.push({
      question: isAsked ? name : zh ? `${name}是怎样的？` : `What should I know about ${name}?`,
      variants: isAsked ? [] : zh ? [`${name}？`, `介绍一下${name}`] : [`${name}?`, `Tell me about ${name}`],
      topic,
      importance,
    });
  };
  for (const section of text.split(/^(?=## )/m)) {
    const heading = /^## (.+)/.exec(section)?.[1];
    if (heading) add(lastPart(heading), 2);
    const rows = section.split('\n').filter(isRow);
    for (const row of rows.slice(1, 9)) add(cellsOf(row)[0], 3);
  }
  return { questions: questions.slice(0, limit) };
}

/** What no document mentions. */
function overlooked({ topics, questions }) {
  const question = questions.some(isChinese) ? '可以货到付款吗？' : 'Can I pay cash on delivery?';
  return [{ question, variants: [], topic: topics[0] ?? '', importance: 3 }];
}

// ------------------------------------------------------------- sorting

function chooseTopics(prompt) {
  const { existing, labels } = JSON.parse(prompt);
  return { topics: [...existing, ...labels.map(({ name }) => name)].slice(0, 12) };
}

function sort(prompt) {
  const { known, new: fresh } = JSON.parse(prompt);
  const seen = new Map(known.map(({ n, question }) => [termsOf(question).join(), n]));
  return {
    questions: fresh.map(({ n, question, from }) => {
      const key = termsOf(question).join();
      const same = seen.get(key) ?? 0;
      if (!same) seen.set(key, n);
      return { n, same, topic: 0, skip: from === 'visitor' && /我的订单|\bmy order\b/i.test(question) };
    }),
  };
}

// ------------------------------------------------------------- answering

function answer(prompt) {
  const sources = [
    ...prompt.matchAll(/<source n="(\d+)" title="([^"]*)"(?: section="([^"]*)")?>\n([\s\S]*?)\n<\/source>/g),
  ].map(([, n, title, section = '', text]) => ({ n: Number(n), title, section, text }));
  const facts = sources.flatMap(factsOf);
  const questions = [...prompt.matchAll(/<question n="(\d+)">\n([\s\S]*?)\n<\/question>/g)];
  return { answers: questions.map(([, q, text]) => settle(Number(q), text.split('\n')[0], facts)) };
}

/** Every table row, and the beginning of every section. */
function factsOf({ n, title, section, text }) {
  const lines = text.split('\n').filter((line) => line.trim());
  const [head, ...rows] = lines.filter(isRow);
  const names = head ? cellsOf(head) : [];
  const facts = rows.map((row) => {
    const [label, ...values] = cellsOf(row);
    const said = values.map((value, i) => `${names[i + 1] ?? ''} ${value}`.trim());
    const zh = isChinese(row + head);
    return {
      name: label,
      say: `${label}${zh ? '：' : ': '}${said.join(zh ? '；' : '; ')}`,
      quotes: [head, row],
    };
  });
  const prose = lines.filter((line) => !isRow(line) && line.length > 14).slice(0, 2);
  if (prose.length > 0) {
    const say = prose.map((line) => line.replace(/^\s*(?:[-*#]+|\d+[.)])\s+/, '')).join('\n');
    facts.push({ name: lastPart(section) || title, say, quotes: prose });
  }
  return facts.map((fact) => ({ ...fact, n }));
}

function settle(q, question, facts) {
  const zh = isChinese(question);
  const wanted = termsOf(question);
  const scored = facts
    .filter(({ say }) => isChinese(say) === zh)
    .map((fact) => {
      const name = termsOf(fact.name);
      const all = new Set([...name, ...termsOf(fact.say)]);
      const exact = question.includes(fact.name) ? 1 : 0;
      return { ...fact, score: exact + wanted.filter((term) => all.has(term)).length / (wanted.length || 1) };
    })
    .sort((a, b) => b.score - a.score);
  const [best] = scored;
  if (!best || best.score < 0.5) {
    const reason = zh ? '网站内容里没有提到这一点。' : 'The website does not say anything about it.';
    return { q, result: 'missing', prepared: '', options: [], reason, search: '' };
  }
  const optionOf = ({ n, say, quotes }) => ({
    answer: /[。.!！?？]$/.test(say) ? say : `${say}${zh ? '。' : '.'}`,
    quotes: quotes.map((text) => ({ source: n, text })),
  });
  // The same words with other numbers.
  const shape = (say) => say.replace(/\d+/g, '#');
  const other = scored.find(
    ({ n, say }) => n !== best.n && say !== best.say && shape(say) === shape(best.say),
  );
  if (other) {
    const reason = zh ? '两处写的数字不一样。' : 'Two places give different numbers.';
    return { q, result: 'conflict', prepared: '', options: [best, other].map(optionOf), reason, search: '' };
  }
  return { q, result: 'answer', prepared: '', options: [optionOf(best)], reason: '', search: '' };
}

/** Character pairs and words, without the ones that every question has. */
function termsOf(text) {
  const plain = text.toLowerCase().replace(/是怎样的|介绍一下|what should i know about|tell me about/g, ' ');
  const words = plain.match(/[a-z0-9]+/g) ?? [];
  const pairs = (plain.match(/[\u3400-\u9fff]+/g) ?? []).flatMap((run) =>
    run.length < 2 ? [run] : [...run].slice(1).map((char, i) => run[i] + char),
  );
  return [...new Set([...words, ...pairs])].sort();
}

// ------------------------------------------------------------- checking and the rest

/** Accepts everything except approximate numbers. */
function check(prompt) {
  return {
    verdicts: JSON.parse(prompt).map(({ n, question, answer = '', phrasings }) => {
      const doubt = /(?:约|\babout) ?\d[\d.]*/i.exec(answer)?.[0];
      const problem = isChinese(question)
        ? `“${doubt}”只是大约的数字，请确认能不能这样回答。`
        : `“${doubt}” is only an approximate number.`;
      return { n, problem: doubt ? problem : '', ok: !doubt, phrasings: phrasings.map((one) => one.n) };
    }),
  };
}

function phrase(prompt) {
  const { question, words, phrasings } = JSON.parse(prompt);
  const end = isChinese(question) ? '。' : '.';
  return {
    sentence: /[。.!！?？]$/.test(words) ? words : `${words}${end}`,
    phrasings: phrasings.map(({ n }) => n),
  };
}

function judge(prompt) {
  const { addresses } = JSON.parse(prompt);
  return {
    origins: addresses.map(({ n, address, examples }) => {
      const worth = /\b(help|docs?|support|kb|wiki|shop|store)\b/i.test(address);
      const zh = examples.some(({ text }) => isChinese(text));
      const reason = zh ? '看起来是同一家的帮助文档。' : 'It looks like a help centre by the same company.';
      return { n, worth, reason: worth ? reason : '' };
    }),
  };
}
