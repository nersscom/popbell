import type { Logger } from './contracts.ts';

/** Characters that a terminal acts on are written out, since values may come from other websites. */
const quoted = (value: unknown): string =>
  String(JSON.stringify(value)).replace(/\p{C}/gu, (char) => `\\u{${char.codePointAt(0)!.toString(16)}}`);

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
      write(`${new Date().toISOString()} ${level.padEnd(5)} ${msg}${details.join('')}`);
    };
  return { info: at('info'), warn: at('warn'), error: at('error') };
}
