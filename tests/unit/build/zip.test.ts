import { describe, expect, it } from 'vitest';
import { zip } from '../../../scripts/zip.mjs';
import { openZip } from '../../../src/server/knowledge/files/zip.ts';

describe('the archive of the mini program component', () => {
  const files: [string, Buffer][] = [
    ['popbell/index.js', Buffer.from('Component({});\n'.repeat(500))],
    ['popbell/说明.md', Buffer.from('把文件夹放进 components。')],
    ['popbell/empty', Buffer.alloc(0)],
  ];

  it('unpacks to what went in', () => {
    const archive = openZip(zip(files));
    for (const [path, content] of files) expect(Buffer.from(archive.read(path)!)).toEqual(content);
    expect(archive.read('popbell/other')).toBeNull();
  });

  it('is the same for the same files', () => {
    expect(zip(files).equals(zip(files))).toBe(true);
  });
});
