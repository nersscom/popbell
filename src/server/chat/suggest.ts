import type { Lang, PageContext, Suggestion } from '../../shared/api.ts';
import { matchPath } from '../../shared/glob.ts';
import type { Knowledge, KnownPage, Site } from '../contracts.ts';
import type { OwnersTexts } from '../extension/texts.ts';
import { splitRuns } from '../knowledge/tokenize.ts';
import { PHRASES } from './phrases.ts';
import { withoutSiteName } from './question.ts';

const MAX_SUGGESTIONS = 4;
const MAX_FROM_HEADINGS = 2;

/** Headings every site has and nobody asks about. */
const BOILERPLATE =
  /^(首页|导航|菜单|目录|搜索|登录|注册|分享|评论|相关|推荐|热门|最新|更多|友情链接|关于我们|联系我们|联系方式|版权|订阅|标签|分类|上一篇|下一篇|home|menu|search|nav|log ?in|sign|share|comment|related|recommend|popular|latest|more|about( us)?$|contact|copyright|subscribe|newsletter|tags|categor|table of contents|footer|follow)/i;
const HAS_ADDRESS = /https?:|www\.|\.(com|cn|net|org|io|top|xyz)\b|@|\d{7,}/i;
const IS_QUESTION =
  /[?？]$|吗$|呢$|^(怎么|如何|为什么|什么是|how|what|why|when|where|who|can|does|is|are)\b/i;

/**
 * Questions to offer on a page, without a model call or a search. Only administrators, indexed pages and the
 * visitor's own page contribute, never other visitors.
 */
export function suggest(
  knowledge: Knowledge,
  site: Site,
  page: PageContext,
  lang: Lang,
  known: KnownPage | null,
  owners?: Pick<OwnersTexts, 'questions' | 'isForeign'>,
): Suggestion[] {
  const { pinned, starters } = site.settings.behavior;
  const words = PHRASES[lang];
  const own = (questions: string[]) => owners?.questions(questions) ?? questions;
  const path = URL.canParse(page.url) ? new URL(page.url).pathname : null;

  const list = new SuggestionList();
  if (path !== null) {
    for (const pin of pinned) if (matchPath(pin.pattern, path)) list.add('pinned', own(pin.questions));
  }
  if (known) list.add('page', own(known.suggestions));
  // Our own words around a heading are only in English and Chinese.
  else if (!owners?.isForeign) {
    const topics = (page.headings ?? [])
      .map((heading) => topicOf(heading, page.title))
      .filter((t) => t !== null);
    list.add(
      'page',
      topics.slice(0, MAX_FROM_HEADINGS).map((t) => (IS_QUESTION.test(t) ? t : words.about(t))),
    );
    if (topics.length > 1) list.add('page', [words.summarise]);
  }
  list.add('starter', own(starters));
  if (list.items.length < 2) {
    list.add('starter', own(knowledge.getPage(site.id, site.baseUrl)?.suggestions ?? []));
  }
  if (list.items.length === 0 && !owners?.isForeign) list.add('starter', words.starters);
  return list.items;
}

class SuggestionList {
  readonly items: Suggestion[] = [];
  private readonly seen = new Set<string>();

  add(kind: Suggestion['kind'], questions: string[]): void {
    for (const question of questions) {
      const text = question.trim();
      const key = sameQuestion(text);
      if (!key || this.seen.has(key) || this.items.length >= MAX_SUGGESTIONS) continue;
      if (this.items.some((item) => asksTheSame(item.text, text))) continue;
      this.seen.add(key);
      this.items.push({ text, kind });
    }
  }
}

/**
 * "G1 和 G2 有什么区别" and "G1 和 G2 两款烘焙机有什么区别": side by side, one of them is enough. With fewer than three
 * words in common they may well be two questions, such as the price of a machine and that of its bundle.
 */
export function asksTheSame(a: string, b: string): boolean {
  const [few, many] = [wordsOf(a), wordsOf(b)].sort((x, y) => x.size - y.size) as [Set<string>, Set<string>];
  return few.size >= 3 && [...few].every((word) => many.has(word));
}

const wordsOf = (text: string) =>
  new Set(
    splitRuns(text)
      .flat()
      .filter((word) => !word.stop)
      .map((word) => word.tokens[0] ?? word.parts.join('')),
  );

export const sameQuestion = (text: string) => text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');

/** The browser's headings are untrusted: only short, plain ones become a question. */
function topicOf(heading: string, title: string): string | null {
  const text = heading
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  const length = [...text].length;
  const limit = /[\u3400-\u9fff]/.test(text) ? 24 : 60;
  if (length < 2 || length > limit || BOILERPLATE.test(text) || HAS_ADDRESS.test(text)) return null;
  if (/[<>{}[\]|\\]/.test(text) || !/\p{L}{2}/u.test(text)) return null;
  return sameQuestion(text) === sameQuestion(withoutSiteName(title)) ? null : text;
}
