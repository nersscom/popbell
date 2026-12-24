import { expect, it } from 'vitest';
import { splitBlocks, splitSentences } from '../../../src/server/chat/blocks.ts';
import { data } from '../../../src/server/chat/prompt.ts';
import { withoutSiteName } from '../../../src/server/chat/question.ts';
import { AnswerParser } from '../../../src/server/chat/sentinels.ts';
import { numbersIn } from '../../../src/server/chat/support.ts';
import { redactPii } from '../../../src/shared/redact.ts';
import { cpuTime } from '../cpu.ts';
import { createWorld, hit } from './fakes.ts';

const parse = (text: string) => {
  const parser = new AnswerParser(3);
  return parser.push(text) + parser.end();
};
const readers = { splitBlocks, splitSentences, data, withoutSiteName, parse, numbersIn, redactPii };

it.each(Object.entries(readers))('%s takes linear time on long runs of one character', (_name, read) => {
  for (const char of '# \n<>[(`|-:?？。.,1一a@') {
    const run = char.repeat(40_000);
    const started = cpuTime();
    for (const text of [`${run}x`, `# ${run}x`, `x ${run}\nx`, `<${run}x`]) read(text);
    expect(cpuTime() - started, JSON.stringify(char)).toBeLessThan(500);
  }
});

it.each(['?', '，', ' ', '#', '<'])('answers a question made of %j in time', async (char) => {
  const world = createWorld();
  world.knowledge.hits = [hit({ text: `退货政策 # ${'#'.repeat(1400)}x` })];
  for (const ready of [true, false]) {
    world.llm.ready = ready;
    const started = cpuTime();
    await world.answer(`退货${char.repeat(20_000)}x`, { session: world.newSession(`${ready}`) });
    expect(cpuTime() - started).toBeLessThan(500);
  }
});
