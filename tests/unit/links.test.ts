import { existsSync, globSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { expect, it } from 'vitest';

const GUIDES = globSync(['*.md', 'docs/**/*.md', 'integrations/**/*.md'], {
  exclude: ['**/node_modules/**'],
});

/** The way GitHub names the anchors of headings. */
const anchorOf = (heading: string) =>
  heading
    .replace(/[*`]/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '')
    .replaceAll(' ', '-');

const anchorsIn = (file: string) => {
  const text = readFileSync(file, 'utf8').replace(/^```.*?^```/gms, '');
  return [...text.matchAll(/^#{1,6} (.+)$/gm)].map(([, heading]) => anchorOf(heading!));
};

it.each(GUIDES)('%s links to files and headings that are there', (guide) => {
  const text = readFileSync(guide, 'utf8').replace(/^```.*?^```/gms, '');
  const broken = [...text.matchAll(/\]\(([^)\s]+)\)/g)]
    .map(([, target]) => decodeURIComponent(target!))
    .filter((target) => !/^[a-z]+:/.test(target))
    .filter((target) => {
      const [path = '', anchor] = target.split('#');
      const file = path ? join(dirname(guide), path) : guide;
      return !existsSync(file) || (anchor !== undefined && !anchorsIn(file).includes(anchor));
    });
  expect(broken).toEqual([]);
});

/** "## …" and "### …", in order: a section that only one language has shows up here. */
const outlineOf = (text: string) => text.replace(/^```.*?^```/gms, '').match(/^#{1,6}(?= )/gm);

it.each(GUIDES.filter((guide) => guide.endsWith('.zh.md')))(
  '%s and the English one belong together',
  (zh) => {
    const en = zh.replace('.zh.md', '.md');
    const [chinese, english] = [readFileSync(zh, 'utf8'), readFileSync(en, 'utf8')];
    const top = (text: string) => text.split('\n').slice(0, 5).join('\n');
    expect(top(english)).toContain(`[中文](${basename(zh)})`);
    expect(top(chinese)).toContain(`[English](${basename(en)})`);
    expect(outlineOf(chinese)).toEqual(outlineOf(english));
  },
);
