import type { ChatMessage } from '../shared/api.ts';

/** A text in one language. */
export interface Reading {
  text: string;
  lang?: string;
}

/**
 * What the visitor reads first, and the original if there is one to look at. The server has already put the text for the visitor
 * first, whoever wrote it. What an answer by the model or a question means to the team is not for the visitor.
 */
export function readingsOf(message: ChatMessage): [first: Reading, original?: Reading] {
  const { mode, translation } = message;
  if (!translation?.text || !/faq|human|extractive/.test(mode!)) return [message];
  return [message, translation];
}

export const shownText = (message: ChatMessage) => readingsOf(message)[0].text;

/** This text should have been in the visitor's language, and is not. */
export const isUntranslated = ({ role, translation }: ChatMessage) =>
  role === 'assistant' && translation?.state === 'failed';

/** Written for this visitor in a language that the content does not have. */
export const isTranslated = (message: ChatMessage | undefined) => !!message?.lang && !isUntranslated(message);
