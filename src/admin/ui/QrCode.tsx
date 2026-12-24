import { useMemo } from 'preact/hooks';
import { qrCode } from '../lib/qr.ts';

/** Light border around the code. Scanners need it. */
const QUIET = 4;
const PICTURE = 1024;

/** Always dark on white, also in the dark theme, because some scanners cannot read it the other way round. */
export function QrCode({ text, label }: { text: string; label: string }) {
  const modules = useMemo(() => qrCode(text), [text]);
  if (!modules) return null;
  const size = modules.length + QUIET * 2;
  return (
    <svg
      class="qr"
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={label}
      shape-rendering="crispEdges"
    >
      <path d={pathOf(modules)} />
    </svg>
  );
}

function pathOf(modules: boolean[][]): string {
  return modules
    .flatMap((row, y) => row.map((dark, x) => (dark ? `M${x + QUIET} ${y + QUIET}h1v1h-1z` : '')))
    .join('');
}

/** A picture large enough to print. */
export function saveQrCode(text: string, name: string): void {
  const modules = qrCode(text);
  if (!modules) return;
  const scale = Math.floor(PICTURE / (modules.length + QUIET * 2));
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = (modules.length + QUIET * 2) * scale;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000';
  modules.forEach((row, y) => {
    row.forEach((dark, x) => {
      if (dark) ctx.fillRect((x + QUIET) * scale, (y + QUIET) * scale, scale, scale);
    });
  });
  const link = document.createElement('a');
  link.href = canvas.toDataURL('image/png');
  link.download = `${name}.png`;
  link.click();
}
