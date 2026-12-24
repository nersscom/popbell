import './browser.ts';
import type { ComponentChildren, VNode } from 'preact';
import { describe, expect, it } from 'vitest';
import { applyEvent } from '../../../src/admin/screens/TryPanel.tsx';
import { AnswerText, plainAnswer } from '../../../src/admin/ui/Answer.tsx';
import { OutLink } from '../../../src/admin/ui/basics.tsx';
import { type AdminSite, type ChatMessage, DEFAULT_SETTINGS } from '../../../src/shared/api.ts';

/** Every element of the tree as [tag, props]. */
function elements(node: ComponentChildren): [unknown, Record<string, unknown>][] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== 'object') return [];
  const { type, props } = node as VNode<Record<string, unknown>>;
  return [[type, props], ...elements(props.children as ComponentChildren)];
}

const site = {
  baseUrl: 'https://example.com',
  allowedOrigins: ['https://*.example.com'],
  settings: {
    ...DEFAULT_SETTINGS,
    behavior: { ...DEFAULT_SETTINGS.behavior, sources: ['https://help.example.org/zh/'] },
  },
} as AdminSite;

describe('answers in the console', () => {
  it('shows HTML from a visitor or a model as text', () => {
    const text =
      '<img src=x onerror=alert(1)> [x](javascript:alert(1)) [y](data:text/html,1) <script>1</script>';
    const tree = elements(AnswerText({ text, site }));
    expect(tree.map(([tag]) => tag)).not.toContain('img');
    expect(tree.map(([tag]) => tag)).not.toContain('script');
    expect(tree.some(([, props]) => 'dangerouslySetInnerHTML' in props)).toBe(false);
    for (const [, props] of tree) expect(String(props.href ?? 'https://ok')).toMatch(/^https?:/);
  });

  it('has no marks in the one line of a list', () => {
    const text = '**G1** 保修 1 年[1]，见[保修政策](/warranty)。\n\n- 进水\n- *摔碰*\n\n2 * 3 = 6';
    expect(plainAnswer(text)).toBe('G1 保修 1 年，见保修政策。 进水 摔碰 2 * 3 = 6');
  });

  it('links to the same places as in the widget', () => {
    const urls = ['/a', 'https://shop.example.com/b', 'https://help.example.org/c', 'https://evil.example/d'];
    const text = urls.map((url, i) => `[${i}](${url})`).join(' ');
    const links = elements(AnswerText({ text, site })).filter(([tag]) => tag === 'a');
    expect(links.map(([, { href }]) => href)).toEqual(['https://example.com/a', ...urls.slice(1, 3)]);
  });

  it('links to a page address only when it is a web address', () => {
    expect(elements(OutLink({ url: 'javascript:alert(1)', children: 'page' })).map(([tag]) => tag)).toEqual([
      'span',
    ]);
    expect(elements(OutLink({ url: 'https://example.com', children: 'page' }))[0]![1]).toMatchObject({
      rel: 'noopener noreferrer',
    });
  });
});

describe('a streamed answer', () => {
  const message = (change: Partial<ChatMessage>): ChatMessage => ({
    id: 'm',
    role: 'assistant',
    text: '',
    status: 'done',
    createdAt: 0,
    pageUrl: null,
    pageTitle: null,
    ...change,
  });

  it('grows with each piece and ends as the stored message', () => {
    const asked = message({ id: 'q', role: 'user', text: 'Why?' });
    let list = applyEvent([], { type: 'meta', messageId: 'a', userMessage: asked });
    list = applyEvent(list, { type: 'delta', text: 'Be' });
    list = applyEvent(list, { type: 'delta', text: 'cause' });
    expect(list).toMatchObject([{ text: 'Why?' }, { id: 'a', text: 'Because', status: 'streaming' }]);
    list = applyEvent(list, {
      type: 'done',
      message: message({ id: 'a', text: 'Because.', answered: true }),
    });
    expect(list).toHaveLength(2);
    expect(list[1]).toMatchObject({ text: 'Because.', status: 'done' });
  });

  it('ignores pieces that arrive before any question', () => {
    expect(applyEvent([], { type: 'delta', text: 'x' })).toEqual([]);
  });
});
