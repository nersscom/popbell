import type { LiveDraft, PageContext } from '../../shared/api.ts';
import { redactPii } from '../../shared/redact.ts';
import type { LlmRequest, Services, Site } from '../contracts.ts';
import { Meter, mostTokens } from '../llm/meter.ts';
import { todayOf } from '../today.ts';
import { extract } from './extractive.ts';
import { answerLanguage } from './language.ts';
import type { Slots } from './live.ts';
import { gather, type Material, MIN_SCORE, numbered } from './material.ts';
import { cleanPage } from './page.ts';
import { buildRequest, MAX_STAFF_TURNS, replyLang } from './prompt.ts';
import { asksOverview, dependsOnPage } from './question.ts';
import { readSearches, rephraseRequest } from './rephrase.ts';
import { AnswerParser, NO_ANSWER, untilMarker } from './sentinels.ts';
import { openQuestion, recentTurns } from './store.ts';

type Deps = Pick<Services, 'db' | 'log' | 'knowledge' | 'llm' | 'guard'> & { slots: Slots };

const TIMEOUT_MS = 60_000;
const REPHRASE_MS = 10_000;
const MAX_QUESTION_CHARS = 1000;
const MAX_SOURCES = 3;

/**
 * Follows the question, because weaker models forget it at the end of the rules. The marks are needed to know the
 * sources and are removed afterwards.
 */
const TASK = `

# This time you write a draft
A member of staff is talking to the visitor and will send your text in their own name after checking it. Write the message itself, ready to send: friendly and direct, as one person writes to another in a chat, in plain text without Markdown. Do not mention sources, the material or an assistant, and do not send the visitor to customer service: this is customer service. Still mark each statement with [n].
Visitors often tell what happened or what they want instead of asking. Then write what the material says about their case; a "no" or a condition is an answer too. When the material answers only a part, write that part and nothing about the rest. Only when it says nothing about the matter, write ${NO_ANSWER} and nothing else. Leave out the follow-up questions and their marker.`;

/**
 * A reply to the latest messages of the visitor, for a member of staff to check. Without a model, or when it fails,
 * the best passage. An empty text means that nothing fits; the sources are then the closest passages.
 */
export async function draftReply(
  deps: Deps,
  site: Site,
  sessionId: string,
  closing: AbortSignal,
): Promise<LiveDraft> {
  const { db, knowledge, llm } = deps;
  const open = openQuestion(db, sessionId);
  if (!open) return { text: '', sources: [] };
  // Staff see everything, the model does not.
  const clean = site.settings.privacy.redactPii ? redactPii : (text: string) => text;
  const question = clean(open.text).slice(-MAX_QUESTION_CHARS);
  const lang = replyLang(question, open.lang);
  const known = open.pageUrl ? knowledge.getPage(site.id, open.pageUrl) : null;
  const page = cleanPage(site, known, { url: open.pageUrl ?? '', title: open.pageTitle ?? '' });
  const turns = recentTurns(db, sessionId, MAX_STAFF_TURNS, clean);
  const before = turns.map((turn) => turn.question);
  const replyIn = answerLanguage(question, { tag: open.lang, before });
  const previous = turns.at(-1)?.question || null;
  const look = (also: string[] = []) => gather(knowledge, { site, question, previous, page, known, also });
  let material = await look();
  if (llm.ready) {
    const attempt = () => {
      const request = requestFor({ site, question, page, material, turns, replyIn });
      return write(deps, site, request, material, closing);
    };
    // A person may have answered this before in the conversation.
    const isEmpty = material.isWeak && !turns.some(({ byStaff }) => byStaff);
    let draft = isEmpty ? null : await attempt();
    if (isEmpty || draft?.text === '') {
      // Once more in the website's words, as for an answer.
      const request = rephraseRequest(db, { site, question, turns, pageTitle: page.title });
      const { searches } = readSearches((await call(deps, site, request, REPHRASE_MS, closing)) ?? '');
      const wider = searches.length ? await look(searches) : material;
      const seen = new Set(material.passages.map(({ text }) => text));
      if (wider.passages.some(({ text }) => !seen.has(text))) {
        material = wider;
        draft = (await attempt()) ?? draft;
      }
    }
    if (draft) return draft;
  }
  const quote = extract(material, question, lang);
  return quote ? { text: plain(quote.text), sources: quote.sources } : nothing(material);
}

function requestFor(
  input: { page: PageContext } & Omit<Parameters<typeof buildRequest>[0], 'onPage' | 'today'>,
): LlmRequest {
  const onPage = dependsOnPage(input.question) || asksOverview(input.question);
  const request = buildRequest({ ...input, onPage, today: todayOf(input.site) });
  request.messages.at(-1)!.content += TASK;
  return request;
}

/** Null when no model could be asked. */
async function write(
  deps: Deps,
  site: Site,
  request: LlmRequest,
  material: Material,
  closing: AbortSignal,
): Promise<LiveDraft | null> {
  const text = await call(deps, site, request, TIMEOUT_MS, closing);
  if (text === null) return null;
  const parser = new AnswerParser(material.passages.length);
  // Models like to add the marker for a detail that is missing. What they wrote before it is the answer.
  const shown = plain(parser.push(untilMarker(text)) + parser.end());
  if (!shown) return nothing(material);
  const cited = parser.cited.map((n) => material.passages[n - 1]!.source);
  return { text: shown, sources: cited.length > 0 ? numbered(cited) : nothing(material).sources };
}

/** The whole answer to one request, or null when there is none. */
async function call(
  { log, llm, guard, slots }: Deps,
  site: Site,
  request: LlmRequest,
  timeoutMs: number,
  closing: AbortSignal,
): Promise<string | null> {
  const signal = AbortSignal.any([closing, AbortSignal.timeout(timeoutMs)]);
  if (!(await slots.acquire(signal))) return null;
  const settle = guard.reserveTokens(site, mostTokens(request));
  const meter = new Meter(request);
  try {
    if (!settle) return null;
    let text = '';
    for await (const event of llm.stream(request, signal)) {
      meter.see(event);
      if (event.type === 'text') text += event.text;
    }
    return text;
  } catch (err) {
    meter.failed(err);
    log.warn('writing a draft failed', { error: String(err) });
    return null;
  } finally {
    slots.release();
    const { tokensIn, tokensOut } = meter.total();
    settle?.(tokensIn + tokensOut);
  }
}

const nothing = ({ passages }: Material): LiveDraft => ({
  text: '',
  sources: numbered(
    passages
      .filter(({ score }) => score >= MIN_SCORE)
      .slice(0, MAX_SOURCES)
      .map(({ source }) => source),
  ),
});

/** Without citations and bold marks. A person sends this as a chat message. */
const plain = (text: string) =>
  text
    .replace(/\s?\[\d{1,3}\]/g, '')
    .replace(/\*\*/g, '')
    .trim();
