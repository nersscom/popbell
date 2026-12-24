import type { FileProblem } from '../../../shared/files.ts';

/** Thrown while reading a file. It carries only the code, because it has to cross into another process. */
export class Unreadable extends Error {
  readonly problem: FileProblem;
  constructor(problem: FileProblem) {
    super(problem);
    this.problem = problem;
  }
}
