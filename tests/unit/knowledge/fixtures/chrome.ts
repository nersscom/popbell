import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A program that is started like Chrome. `script` runs in Node; `answer(id, result)` replies to a command. */
export function fakeChrome(script: string): { path: string; remove(): void } {
  const dir = mkdtempSync(join(tmpdir(), 'popbell-fake-chrome-'));
  const path = join(dir, 'chrome');
  const prelude = `
    const fs = require('node:fs');
    const out = fs.createWriteStream(null, { fd: 4 });
    const answer = (id, result) => out.write(JSON.stringify({ id, result }) + '\\0');
    const commands = (handle) => {
      let rest = '';
      fs.createReadStream(null, { fd: 3 }).on('data', (chunk) => {
        const parts = (rest + chunk).split('\\0');
        rest = parts.pop();
        for (const part of parts) handle(JSON.parse(part));
      }).on('end', () => process.exit(0));
    };`;
  writeFileSync(path, `#!${process.execPath}\n${prelude}\n${script}`);
  chmodSync(path, 0o755);
  return { path, remove: () => rmSync(dir, { recursive: true, force: true }) };
}
