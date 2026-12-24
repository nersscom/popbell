import { EMAIL, halfWidth, PHONES } from '../../shared/redact.ts';

const WECHAT =
  /(?:微信|微x|薇信|\bwechat|\bweixin|\bvx|\bwx)(?:号|\s?id)?\s*(?:[:：是为]|is)?\s*([a-z][\w-]{5,19})(?![\w@.-])/i;

/** A way to reach the visitor in what they typed: an email address, a phone number or a WeChat ID. */
export function contactIn(text: string): { contact: string; found: string } | null {
  const plain = halfWidth(text);
  for (const pattern of [EMAIL, ...PHONES]) {
    // The patterns are global, and `search` does not care where the last search ended.
    const at = plain.search(pattern);
    if (at < 0) continue;
    pattern.lastIndex = at;
    const contact = pattern.exec(plain)![0];
    pattern.lastIndex = 0;
    return { contact, found: text.slice(at, at + contact.length) };
  }
  const wechat = WECHAT.exec(plain);
  return wechat && { contact: wechat[1]!, found: text.slice(wechat.index, wechat.index + wechat[0].length) };
}
