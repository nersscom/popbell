import type { PowChallenge, PowSolution } from '../shared/api.ts';
import { leadingZeroBits, prefixHasher } from './sha256.ts';

const SLICE_MS = 8;

/** Solves on the main thread in short slices, so scrolling and typing stay smooth. */
export function solve({ c, bits }: PowChallenge): Promise<PowSolution> {
  const hash = prefixHasher(new TextEncoder().encode(`${c}.`));
  // A message channel yields to input and rendering without the 4 ms clamp of nested timers.
  const { port1, port2 } = new MessageChannel();
  return new Promise((resolve) => {
    let n = 0;
    port1.onmessage = () => {
      const until = performance.now() + SLICE_MS;
      do {
        for (let end = n + 64; n < end; n++) {
          if (leadingZeroBits(hash(String(n))) >= bits) {
            port1.close();
            resolve({ c, n });
            return;
          }
        }
      } while (performance.now() < until);
      port2.postMessage(0);
    };
    port2.postMessage(0);
  });
}
