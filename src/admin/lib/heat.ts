/** Four steps from "never asked" to "asked often", measured against the busiest question. */
export function heat(hits: number, most: number): 0 | 1 | 2 | 3 {
  if (!hits) return 0;
  const share = Math.sqrt(hits / most);
  return share > 0.66 ? 3 : share > 0.33 ? 2 : 1;
}
