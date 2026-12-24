/** Round tick values from 0 to at least `max`, at most four steps, whole numbers only. */
export function ticks(max: number): number[] {
  if (max <= 0) return [0, 1];
  const rough = max / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(1, [1, 2, 5, 10].map((m) => m * power).find((s) => s >= rough)!);
  const out = [0];
  while (out.at(-1)! < max) out.push(out.at(-1)! + step);
  return out;
}

/** Indexes of the days that get a label: evenly spaced, always including the newest. */
export function labelled(count: number, room: number): Set<number> {
  const every = Math.max(1, Math.ceil(count / Math.max(1, room)));
  const out = new Set<number>();
  for (let i = count - 1; i >= 0; i -= every) out.add(i);
  return out;
}

/** A column with rounded top corners that stands square on its base. */
export function columnPath(x: number, top: number, width: number, height: number, round: boolean): string {
  const r = round ? Math.min(4, width / 2, height) : 0;
  return `M${x} ${top + height}V${top + r}q0 ${-r} ${r} ${-r}h${width - 2 * r}q${r} 0 ${r} ${r}V${top + height}Z`;
}
