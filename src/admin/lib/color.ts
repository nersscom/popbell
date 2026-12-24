/** The server also accepts "#abc". */
export const isHexColor = (text: string): boolean => /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(text);

export function toLongHex(hex: string): string {
  return hex.length === 4 ? `#${[...hex.slice(1)].map((c) => c + c).join('')}` : hex;
}

export function rgbOf(hex: string): [number, number, number] {
  const value = Number.parseInt(toLongHex(hex).slice(1), 16);
  return [value >> 16, (value >> 8) & 255, value & 255];
}
