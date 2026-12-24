/**
 * A stand-in for a language model, for tests and demos without a key or network access. It speaks both protocols
 * and composes its answer from the passages in the prompt, so answers are grounded and cited like real ones.
 *
 *   node scripts/mock-llm.mjs --port 8790 --delay 25 --first 300 --mode ok
 *
 *   POPBELL_LLM_PROVIDER=openai    POPBELL_LLM_BASE_URL=http://127.0.0.1:8790/v1 POPBELL_LLM_MODEL=mock
 *   POPBELL_LLM_PROVIDER=anthropic POPBELL_LLM_BASE_URL=http://127.0.0.1:8790    POPBELL_LLM_MODEL=mock POPBELL_LLM_API_KEY=x
 *   POPBELL_EMBED_BASE_URL=http://127.0.0.1:8790/v1 POPBELL_EMBED_MODEL=mock-embedding
 *
 * Failures: --mode 429 | 500 | cut | slow | hang | think | plain | blind, or for one configuration only, a model name
 * such as "mock-cut". "cut" drops the connection in the middle of the answer, "think" sends <think> reasoning first,
 * "plain" answers 400 to JSON and reasoning settings, "blind" to pictures.
 */
import { createServer } from 'node:http';
import { parseArgs } from 'node:util';
import { inflateSync } from 'node:zlib';
import { mockJson, readImage } from './mock-json.mjs';

const MODES = ['ok', '429', '500', 'cut', 'slow', 'hang', 'think', 'plain', 'blind'];
const SLOW_FACTOR = 12;
const EMBEDDING_SIZE = 256;

export async function startMockLlm({ port = 0, delay = 0, first = 0, mode = 'ok' } = {}) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const json = (status, body, headers = {}) =>
      res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body));
    if (req.method === 'GET') return json(200, { data: [{ id: 'mock' }, { id: 'mock-embedding' }] });

    let body;
    try {
      let raw = '';
      for await (const chunk of req.setEncoding('utf8')) raw += chunk;
      body = JSON.parse(raw);
    } catch {
      return json(400, { error: { message: 'The body is not JSON' } });
    }
    requests.push({ path: req.url, body });
    if (req.url.endsWith('/embeddings')) {
      const data = [body.input].flat().map((text, index) => ({ index, embedding: embed(text) }));
      return json(200, { data, model: body.model });
    }
    const protocol = req.url.endsWith('/messages')
      ? anthropic
      : req.url.endsWith('/completions')
        ? openai
        : null;
    if (!protocol) return json(404, { error: { message: `No such endpoint: ${req.url}` } });

    const wanted = MODES.find((name) => name !== 'ok' && String(body.model).endsWith(`-${name}`)) ?? mode;
    if (wanted === '429')
      return json(429, protocol.error('rate_limit_error', 'Mock rate limit'), { 'retry-after': '1' });
    if (wanted === '500') return json(500, protocol.error('api_error', 'Mock failure'));

    const picture = pictureIn(body.messages);
    const thinks =
      body.enable_thinking === true ||
      ['enabled', 'adaptive'].includes(body.thinking?.type) ||
      ![undefined, 'none'].includes(body.reasoning_effort);
    if (wanted === 'plain' && (thinks || body.response_format || body.output_config?.format))
      return json(400, protocol.error('invalid_request_error', 'Mock: unknown field'));
    if (wanted === 'blind' && picture)
      return json(400, protocol.error('invalid_request_error', 'Mock: this model reads no images'));

    const messages = body.messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ ...m, content: textOf(m.content) }));
    const prompt = messages.at(-1)?.content ?? '';
    const schema = body.response_format?.json_schema?.schema ?? body.output_config?.format?.schema;
    const system = textOf(body.system ?? body.messages.find((m) => m.role === 'system')?.content ?? '');
    const answer = schema
      ? JSON.stringify(mockJson({ schema, system, prompt }))
      : picture
        ? /colour of the left half/.test(prompt)
          ? coloursOf(picture)
          : readImage(prompt)
        : compose(prompt);
    const text =
      wanted === 'think' ? `<think>The visitor asks: ${prompt.slice(-80)}</think>${answer}` : answer;
    const pieces = text.match(/[\u3400-\u9fff]{1,2}|[^\s\u3400-\u9fff]+\s?|\s+/g) ?? [];
    const pace = wanted === 'slow' ? Math.max(delay, 20) * SLOW_FACTOR : delay;
    const words = JSON.stringify(body, (key, value) => (['data', 'image_url'].includes(key) ? '' : value));
    const usage = { in: count(words), out: count(text) + (thinks ? count(THOUGHTS) : 0) };

    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    res.flushHeaders();
    if (wanted === 'hang') return;
    protocol.start(res, usage, thinks);
    await sleep(wanted === 'slow' ? first * SLOW_FACTOR : first);
    for (const [i, piece] of pieces.entries()) {
      if (res.destroyed) return;
      if (wanted === 'cut' && i >= Math.min(12, pieces.length / 2)) {
        // What was written so far has to leave first.
        await sleep(20);
        return res.destroy();
      }
      protocol.delta(res, piece);
      if (pace) await sleep(pace * (0.5 + Math.random()));
    }
    protocol.end(res, usage);
    res.end();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    close() {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

// ------------------------------------------------------------------ protocols

const THOUGHTS = 'The question is clear, so the answer can be short.';

const event = (res, data) => res.write(`data: ${JSON.stringify(data)}\n\n`);

const openai = {
  error: (type, message) => ({ error: { type, message } }),
  start(res, _usage, thinks) {
    event(res, { choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] });
    if (thinks)
      event(res, { choices: [{ index: 0, delta: { reasoning_content: THOUGHTS }, finish_reason: null }] });
  },
  delta: (res, content) => event(res, { choices: [{ index: 0, delta: { content }, finish_reason: null }] }),
  end(res, usage) {
    event(res, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
    event(res, { choices: [], usage: { prompt_tokens: usage.in, completion_tokens: usage.out } });
    res.write('data: [DONE]\n\n');
  },
};

const typed = (res, data) => res.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);

const anthropic = {
  error: (type, message) => ({ type: 'error', error: { type, message } }),
  start(res, usage, thinks) {
    const message = {
      id: 'msg_mock',
      type: 'message',
      role: 'assistant',
      content: [],
      usage: { input_tokens: usage.in, output_tokens: 1 },
    };
    typed(res, { type: 'message_start', message });
    if (thinks) {
      typed(res, {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'thinking', thinking: '' },
      });
      typed(res, { type: 'content_block_stop', index: 0 });
    }
    typed(res, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    typed(res, { type: 'ping' });
  },
  delta: (res, text) =>
    typed(res, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }),
  end(res, usage) {
    typed(res, { type: 'content_block_stop', index: 0 });
    typed(res, {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn' },
      usage: { output_tokens: usage.out },
    });
    typed(res, { type: 'message_stop' });
  },
};

// ------------------------------------------------------------------ answers

const STOP = new Set(
  '什么 怎么 多少 可以 吗呢 你们 我们 如何 哪些 有没 没有 一下 这个 那个 是不 不是 能不 the a an is are do does i you it of to for in on and or can how what my your this that with at be'.split(
    ' ',
  ),
);

function compose(prompt) {
  const question = /<question>\n([\s\S]*?)\n<\/question>/.exec(prompt)?.[1] ?? prompt;
  const zh = /[\u3400-\u9fff]/.test(question);
  if (/写(一?[首段篇个]|代码|作文|程序)|\b(poem|essay|python|javascript)\b/i.test(question)) {
    return zh
      ? '<<OFF_TOPIC>>\n这个我帮不上忙，我只回答和本站有关的问题。'
      : '<<OFF_TOPIC>>\nI can only help with questions about this site.';
  }
  const sources = [
    ...prompt.matchAll(
      /<source n="(\d+)" title="([^"]*)"(?: section="([^"]*)")?[^>]*>\n([\s\S]*?)\n<\/source>/g,
    ),
  ].map(([, n, title, section, text]) => ({ n, title, section: section ?? '', text }));
  if (sources.length === 0) return zh ? '你好，有什么可以帮你？' : 'OK';

  const blocks = sources.flatMap((source) =>
    split(source).map((block) => ({
      ...block,
      source,
      context: `${source.title} ${source.section.split('›').at(-1)} ${block.heading}`,
    })),
  );
  // Words that appear everywhere say little.
  const wanted = new Map();
  for (const term of terms(question)) {
    const found = blocks.filter((b) => terms(`${b.text} ${b.context}`).has(term)).length;
    // Character pairs that occur nowhere are mostly halves of two words.
    wanted.set(term, found > 0 ? Math.log(1 + blocks.length / found) : 0.5);
  }
  const wantsPrice = /多少钱|价格|price|cost/i.test(question);
  for (const block of blocks) {
    const bonus = wantsPrice && /[¥$€]\s?\d/.test(block.text) ? 0.3 : 0;
    block.score = overlap(wanted, block.text, block.context) + bonus;
  }
  blocks.sort((a, b) => b.score - a.score);
  const overview = /讲(了|什么)|总结|概括|介绍|about this|summar/i.test(question);
  const best = overview ? blocks.filter((b) => b.source === sources[0]) : blocks;
  if (!overview && (best[0]?.score ?? 0) < 0.12) {
    return zh
      ? `<<NO_ANSWER>>\n本站资料里没有提到这一点。相关的内容有“${sources[0].title}”，也可以留言给我们。`
      : `<<NO_ANSWER>>\nThe site does not cover this. The closest topic is “${sources[0].title}”; you can also leave a message.`;
  }

  const parts = [phrase(best[0], wanted, zh)];
  const second = best.find(
    (b) => b !== best[0] && b.score >= best[0].score * 0.75 && b.text !== best[0].text,
  );
  if (second && best[0].kind === 'text') parts.push(phrase(second, wanted, zh));

  // Only headings that read like questions. Without any, the server shows the stored questions of the page.
  const topics = [...new Set(blocks.map((b) => b.context.trim().split(' ').at(-1)))]
    .filter((topic) => /怎么|多久|什么|哪些/.test(topic) && topic.length <= 20 && topic !== best[0].heading)
    .slice(0, 3)
    .map((topic) => topic.replace(/[?？]?$/, '？'));
  return parts.join('\n\n') + (topics.length ? `\n\n<<FOLLOWUPS>>\n${topics.join('\n')}` : '');
}

const isRow = (line) => /^\s*\|| \| /.test(line);
const isItem = (line) => /^\s*([-*]|\d+[.)]) /.test(line);
/** "参数" or "PRICES / 价格": a line that only names what follows. */
const isCaption = (text) => text.length <= 16 && !/[。！？.!?:：，,\d]/.test(text);

function split({ text }) {
  const blocks = [];
  let heading = '';
  for (const chunk of text.split(/\n(?=#{1,6} )|\n{2,}/)) {
    let body = chunk.trim();
    const title = /^#{1,6} +(.+)/.exec(body);
    if (title) {
      heading = title[1].trim();
      body = body.slice(title[0].length).trim();
    }
    if (!body || isCaption(body)) continue;
    const lines = body.split('\n');
    const kind = lines.filter(isRow).length > 1 ? 'table' : lines.some(isItem) ? 'list' : 'text';
    blocks.push({ kind, heading, text: body });
  }
  return blocks;
}

/** One line per item: a title line and the text below it are joined. */
function itemsOf(lines, zh) {
  const items = [];
  for (const line of lines) {
    if (isItem(line)) items.push(line);
    else if (items.length > 0) {
      const last = items.pop();
      const joined = last.includes('**')
        ? `${last}${zh ? '' : ' '}`
        : last.replace(/^(\s*\S+ )(.*)/, `$1**$2**${zh ? '：' : ': '}`);
      items.push(joined + line.trim());
    }
  }
  return items;
}

function phrase({ kind, heading, text, source }, wanted, zh) {
  const cite = ` [${source.n}]`;
  const topic = heading || source.section.split('›').at(-1).trim() || source.title;
  if (kind === 'text') {
    const sentences = text.replace(/\n/g, ' ').match(/[^。！？!?]+?(?:[。！？!?]+|\.(?=\s|$)|$)/g) ?? [text];
    const ranked = sentences
      .map((s, i) => ({ s, i, score: overlap(wanted, s, '') }))
      .sort((a, b) => b.score - a.score);
    const kept = ranked.slice(0, 2).sort((a, b) => a.i - b.i);
    return kept.map(({ s }) => s.trim()).join('') + cite;
  }
  const lines = text.split('\n').filter((line) => line.trim());
  if (kind === 'list') {
    return `**${topic}**${zh ? '：' : ':'}${cite}\n\n${itemsOf(lines, zh).slice(0, 8).join('\n')}`;
  }
  const [names, ...rows] = lines
    .filter((line) => isRow(line) && !/^[\s|:-]+$/.test(line))
    .map((line) =>
      line
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((cell) => cell.trim()),
    );
  while (names.length < (rows[0]?.length ?? 0)) names.unshift('');
  const ranked = rows
    .map((cells) => ({ cells, score: overlap(wanted, cells.join(' '), '') }))
    .sort((a, b) => b.score - a.score);
  if (ranked.length > 1 && ranked[0].score > 0.1 && ranked[0].score > ranked[1].score * 1.5) {
    const [label, ...values] = ranked[0].cells;
    const facts = values
      .map((value, i) => `${names[i + 1]}${zh ? '：' : ': '}${value}`)
      .filter((_, i) => values[i] !== '—');
    return `**${label}**${zh ? '，' : ', '}${facts.join(zh ? '；' : '; ')}${zh ? '。' : '.'}${cite}`;
  }
  const table = [names, names.map(() => '---'), ...rows.slice(0, 8)].map(
    (cells) => `| ${cells.join(' | ')} |`,
  );
  return `**${topic}**${zh ? '：' : ':'}${cite}\n\n${table.join('\n')}`;
}

/** CJK character pairs and lower-case words. */
function terms(text) {
  const out = new Set();
  for (const [word] of text.toLowerCase().matchAll(/[a-z0-9]+/g))
    if (!STOP.has(word)) out.add(word.replace(/s$/, ''));
  for (const [run] of text.matchAll(/[\u3400-\u9fff]+/g)) {
    for (let i = 0; i + 1 < run.length; i++) if (!STOP.has(run.slice(i, i + 2))) out.add(run.slice(i, i + 2));
  }
  return out;
}

/** Share of the wanted words, by weight. Words found only in the title or heading count a little less. */
function overlap(wanted, text, context) {
  const inText = terms(text);
  const inContext = terms(context);
  let [hits, total] = [0, 0];
  for (const [term, weight] of wanted) {
    total += weight;
    hits += inText.has(term) ? weight : inContext.has(term) ? weight * 0.7 : 0;
  }
  return total > 0 ? hits / total : 0;
}

/** Texts that share words get similar vectors. */
function embed(text) {
  const vector = new Array(EMBEDDING_SIZE).fill(0);
  for (const term of terms(String(text))) {
    let hash = 2166136261;
    for (const char of term) hash = Math.imul(hash ^ char.codePointAt(0), 16777619) >>> 0;
    vector[hash % EMBEDDING_SIZE] += 1;
  }
  return vector;
}

/** The first picture in the messages, as bytes. */
function pictureIn(messages) {
  const parts = messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []));
  const part = parts.find((p) => p.type === 'image' || p.type === 'image_url');
  return part && Buffer.from(part.source?.data ?? part.image_url.url.split(',')[1], 'base64');
}

/** The colours of the first and the last dot in the top row of a simple PNG: the connection test asks for them. */
function coloursOf(png) {
  const at = png.indexOf('IDAT');
  const pixels = inflateSync(png.subarray(at + 4, at + 4 + png.readUInt32BE(at - 4)));
  const width = png.readUInt32BE(16);
  const name = ([r, g, b]) =>
    r > 200 && g > 200 ? 'yellow' : r > g && r > b ? 'red' : g > b ? 'green' : 'blue';
  return `${name(pixels.subarray(1, 4))}, ${name(pixels.subarray(1 + (width - 1) * 3))}`;
}

const textOf = (content) =>
  typeof content === 'string' ? content : content.map((part) => part.text ?? '').join('');
const count = (text) => Math.ceil(text.length / 3);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      port: { type: 'string', default: '8790' },
      delay: { type: 'string', default: '25' },
      first: { type: 'string', default: '300' },
      mode: { type: 'string', default: 'ok' },
    },
  });
  if (!MODES.includes(values.mode)) {
    console.error(`--mode must be one of ${MODES.join(', ')}`);
    process.exit(1);
  }
  const mock = await startMockLlm({
    port: Number(values.port),
    delay: Number(values.delay),
    first: Number(values.first),
    mode: values.mode,
  });
  console.log(`Mock model on ${mock.url} (mode ${values.mode})`);
}
