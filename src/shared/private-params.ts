/**
 * Names of parameters whose values are private, as snake_case. The first ones are hardly ever part of another word;
 * "phone" and the like are, as in "headphones".
 */
const PRIVATE =
  /token|secret(?!ar)|passw|pwd|signature|api[_-]?key|e[_-]?mail|(^|[^a-z])(otp|jwt|open[_-]?id|(tele|mobile)?phone(number)?|mobile)(?![a-z])/;
/** These names are also used for harmless values such as ?code=A100, so the length decides. */
const MAYBE_PRIVATE = /(^|[^a-z])(o?auth|session|sid|sig|code|key|state|ticket)(?![a-z])|sess(ion)?id/;

/**
 * Whether a parameter in the address of a page may be a one-time link, a credential or personal data. The widget does
 * not send such parameters, and the server drops them once more: scripts and old copies of the widget write to it too.
 */
export function isPrivateParam(name: string, value: string): boolean {
  const words = name.replace(/[A-Z]+(?![a-z])|[A-Z]/g, '_$&').toLowerCase();
  return PRIVATE.test(words) || (value.length >= 16 && MAYBE_PRIVATE.test(words));
}
