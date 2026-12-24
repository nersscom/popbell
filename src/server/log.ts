import type { Logger } from './contracts.ts';

/** Characters that a terminal acts on are written out, since values may come from other websites. */
const quoted = (value: unknown): string =>
  String(JSON.stringify(value)).replace(/\p{C}/gu, (char) => `\\u{${char.codePointAt(0)!.toString(16)}}`);

/** Nothing here logs an API key on purpose. This is for one that somebody puts into an address, for example. */
const withoutKeys = (line: string) => line.replace(/popbell_[0-9a-z]{16,}/gi, 'popbell_…');

/** One line per event: time in UTC, level, message, then key=value pairs. */
export function createLogger(write: (line: string) => void = (line) => console.log(line)): Logger {
  const at =
    (level: string) =>
    (msg: string, fields: Record<string, unknown> = {}): void => {
      const details = Object.entries(fields)
        .filter(([, value]) => value !== undefined)
        .map(
          ([key, value]) =>
            ` ${key}=${typeof value === 'string' && !/[\s"=\p{C}]/u.test(value) ? value : quoted(value)}`,
        );
      write(withoutKeys(`${new Date().toISOString()} ${level.padEnd(5)} ${msg}${details.join('')}`));
    };
  return { info: at('info'), warn: at('warn'), error: at('error') };
}
