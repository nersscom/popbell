import type { LlmPart, LlmRequest } from '../contracts.ts';
import { describeShape } from './schema.ts';

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/g;

/** Rough count for budgets when a provider reports no usage: about one per CJK character, one per four others. */
export function estimateTokens(text: string): number {
  return Math.ceil(tokenWeight(text));
}

/** The same before rounding, so that pieces of a text add up to the whole. */
export function tokenWeight(text: string): number {
  const cjk = text.match(CJK)?.length ?? 0;
  return cjk + (text.length - cjk) / 4;
}

/** About what services charge for a picture of 1600 pixels, the largest that is sent. */
const IMAGE_TOKENS = 2500;

export function promptTokens(req: LlmRequest): number {
  const parts = req.messages.flatMap(({ content }) =>
    typeof content === 'string' ? estimateTokens(content) : content.map(partTokens),
  );
  const shape = req.json ? estimateTokens(describeShape(req.json)) : 0;
  return parts.reduce((sum, tokens) => sum + tokens, estimateTokens(req.system) + shape);
}

const partTokens = (part: LlmPart) => (part.type === 'text' ? estimateTokens(part.text) : IMAGE_TOKENS);
