import type { TryAnswer } from '../../shared/api.ts';
import type { Translation } from '../../shared/languages.ts';
import type { Material } from '../chat/material.ts';
import type { PHRASES } from '../chat/phrases.ts';
import type { TextRequest, Turn } from '../chat/prompt.ts';
import type { FaqHit, Site } from '../contracts.ts';

export type Phrases = (typeof PHRASES)['en'];

/**
 * One request to the model of the site: with its own place in the queue, its tokens reserved from the site's daily budget and added
 * to the cost of the answer. Throws when the model fails, the budget is used up or `timeoutMs` has passed.
 */
export type AskModel = (request: TextRequest, options: { timeoutMs: number }) => Promise<string>;

export interface Heard {
  /** Code from LANGUAGES: what the visitor reads. */
  lang: string;
  /**
   * The question in a language of the knowledge base, and complete by itself: the one before it is not searched for as well. Every
   * rule of ours that looks at words gets this one, and it is what an unanswered question is recorded as.
   */
  question: string;
  /** More to search for, such as the original wording. */
  also: string[];
  /** An FAQ entry that asks the same, whatever its `score`. The add-on has checked numbers, "not" and intent. */
  faq: FaqHit | null;
  /**
   * The question could not be translated, so nobody knows what to search for. Apart from the fixed sentences the visitor is told that
   * there is no answer right now: a guess from the words that happen to match would be worse.
   */
  lost?: boolean;
  /** Nothing to do with the website. Counts only if the search finds nothing either. No model is asked a second time. */
  unrelated: boolean;
  /** What the server says by itself, in the visitor's language. */
  phrases: Phrases;
  /** For "Reply in …". */
  writeIn: string;
  /**
   * Goes before the question in the request to the model, as our own words. Empty: nothing. Answers are cached by the original
   * question, `lang` and these rules.
   */
  rules: string;
  /** The prepared answer in the visitor's language. Null when it cannot be had: then the model answers from passages. */
  sayFaq(faq: FaqHit): Promise<Said | null>;
  /**
   * Looks at a finished answer of the model before the visitor sees it. Marks such as [1] are positions in the visitor's list of
   * sources and stay in the text; they are not the numbers in `material`. Suggested questions pass through here as well, one by one,
   * and those with faults are left out. When this throws, that is a fault.
   */
  review(text: string, material: Material): Said | { faults: string[] };
  /**
   * The model failed the review twice, or could not be asked. `text` is an answer in the language of the knowledge base, or a
   * passage of it, with its marks. `translate`: the model works, so that it can be tried to translate the text as it stands.
   */
  original(text: string, translate: boolean): Promise<Said>;
}

/** What the visitor gets. `translation` is the same for the team. */
export interface Said {
  text: string;
  translation?: Translation;
}

export interface AnswerHooks {
  /** Null: the question is answered as always, because it needs no translation. */
  hear(input: {
    site: Site;
    /** As it is stored: personal data is masked already. */
    question: string;
    /** Of the window: a code from LANGUAGES, or empty when it is none of them. */
    tag: string;
    /** The visitor has picked `tag`. */
    chosen: boolean;
    turns: Turn[];
    /** Null when somebody tries out a question. */
    sessionId: string | null;
    ask: AskModel;
    signal: AbortSignal;
  }): Promise<Heard | null>;
  /**
   * After question and answer are stored, in the same transaction, also for an answer that was stopped or failed. It may run again
   * when the disk was full. `said` is null for the fixed sentences of the server and when there is no text.
   */
  stored?(input: { site: Site; questionId: string; answerId: string; heard: Heard; said: Said | null }): void;
  /** For POST /try. */
  tried?(heard: Heard, said: Said | null): TryAnswer['translated'];
}
