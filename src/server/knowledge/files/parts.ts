import type { FileProblem } from '../../../shared/files.ts';

/** Characters in the text of one file. What is longer is cut off. */
export const MAX_TEXT = 500_000;

export interface FileParts {
  /** As the file itself says. Empty when it does not. */
  title: string;
  /** In reading order. A number stands for a picture that only a model can read, such as a scanned page. */
  parts: (string | number)[];
  /** What is missing although the file could be read. */
  problem: FileProblem | null;
}
