import { expect, it } from 'vitest';
import { overlookedPrompt, readingPrompt } from '../../../src/server/prep/prompts.ts';

const site = { name: 'Shop', baseUrl: 'https://example.com' };
const reply = (...questions: string[]) => ({
  questions: questions.map((question) => ({ question, variants: [], topic: 'Payment', importance: 3 })),
});
const missing = (known: string[], ...answered: string[]) => {
  const prompt = overlookedPrompt({ site, topics: [], questions: known, limit: 5 });
  return { ...prompt, kept: prompt.read(reply(...answered))?.map(({ question }) => question) };
};

it('asks for missing questions in the language of the list, and drops those in another', () => {
  const english = missing(['Do you repair roasters?'], '支持哪些付款方式？', 'Can I pay by card?');
  expect(english.system).toContain('Write in the language that most questions on the list are in');
  expect(english.kept).toEqual(['Can I pay by card?']);

  const chinese = missing(['G1 保修多久？'], '支持哪些付款方式？', 'Can I pay by card?');
  expect(chinese.system).toContain('Write in Chinese.');
  expect(chinese.kept).toEqual(['支持哪些付款方式？']);
});

it('keeps missing questions in both languages for a website in both', () => {
  const both = missing(
    ['G1 保修多久？', 'Do you repair roasters?'],
    '支持哪些付款方式？',
    'Can I pay by card?',
  );
  expect(both.kept).toHaveLength(2);
});

it('drops Chinese questions about a text without a Chinese word', () => {
  const read = (text: string) =>
    readingPrompt({ siteName: 'Shop', title: 'Prices', text, topics: [], limit: 5 })
      .read(reply('烘焙课多少钱？', 'How much is the course?'))
      ?.map(({ question }) => question);
  expect(read('The course costs $45.')).toEqual(['How much is the course?']);
  expect(read('The course (烘焙课) costs $45.')).toHaveLength(2);
});
