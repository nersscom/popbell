/** Catches slips such as an empty field or "ok". Whether somebody answers there cannot be told. */
export const isReachable = (contact: string) => (contact.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 4;
