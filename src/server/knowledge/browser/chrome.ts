import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { setPriority, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { type Cdp, type CdpEvent, connect } from './cdp.ts';

const START_MS = 20_000;
const PROFILE = 'popbell-browser-';

/** Where Chrome and Chromium usually are. The first ones are the programs themselves, not the scripts around them. */
const USUAL: Partial<Record<NodeJS.Platform, string[]>> = {
  linux: [
    '/opt/google/chrome/chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ],
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ],
  win32: [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ],
};

/** The program behind POPBELL_CHROME, or null when there is none. */
export function findChrome(setting: string): string | null {
  const places = setting === 'auto' ? (USUAL[process.platform] ?? []) : [setting];
  return places.find((path) => path && existsSync(path)) ?? null;
}

/**
 * The browser runs scripts of websites on the owner's server. All its requests are answered by this process (see
 * network.ts), so it needs no way out of its own: names lead nowhere, and what goes around the interception, such as
 * WebSockets, ends at a proxy that does not exist.
 */
const ARGUMENTS = [
  '--headless',
  '--remote-debugging-pipe',
  '--no-startup-window',
  // No way out.
  '--proxy-server=http://proxy.invalid:9',
  '--proxy-bypass-list=<-loopback>',
  '--host-resolver-rules=MAP * ~NOTFOUND',
  '--webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--disable-quic',
  '--no-pings',
  // Nothing of the browser's own: updates, reports, accounts, devices in the network.
  '--disable-background-networking',
  '--disable-breakpad',
  '--disable-component-extensions-with-background-pages',
  '--disable-component-update',
  '--disable-default-apps',
  '--disable-domain-reliability',
  '--disable-extensions',
  '--disable-field-trial-config',
  '--disable-search-engine-choice-screen',
  '--disable-sync',
  '--metrics-recording-only',
  '--no-default-browser-check',
  '--no-first-run',
  '--no-service-autorun',
  '--password-store=basic',
  '--use-mock-keychain',
  `--disable-features=${[
    'AimEnabled',
    'BackForwardCache',
    'DialMediaRouteProvider',
    'HttpsFirstBalancedModeAutoEnable',
    'HttpsUpgrades',
    'MediaRouter',
    'NetworkTimeServiceQuerying',
    'OptimizationHints',
    'PreconnectToSearch',
    'Prerender2',
  ]}`,
  // Nothing that text does not need.
  '--deny-permission-prompts',
  '--disable-file-system',
  '--disable-gpu',
  '--disable-notifications',
  '--disable-shared-workers',
  '--disable-software-rasterizer',
  '--disable-speech-api',
  '--mute-audio',
  '--js-flags=--max-old-space-size=512',
  // A page nobody looks at must not be slowed down.
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  // Containers have a tiny /dev/shm.
  '--disable-dev-shm-usage',
];

export interface Chrome {
  cdp: Cdp;
  userAgent: string;
  /** Resolves when the process has ended. */
  ended: Promise<void>;
  /** Bytes that belong to the browser alone. Null where the system does not tell. */
  memory(): Promise<number | null>;
  /** Ends the browser with everything it has started, and deletes its files. */
  kill(): Promise<void>;
}

export class ChromeError extends Error {}

/** Starts a browser with an empty profile in a process group of its own. Throws ChromeError with what to do. */
export async function startChrome(
  path: string,
  opts: { sandbox: boolean; onEvent: (event: CdpEvent) => void; signal: AbortSignal; startMs?: number },
): Promise<Chrome> {
  removeLeftovers();
  const profile = mkdtempSync(join(tmpdir(), `${PROFILE}${process.pid}-`));
  const child = spawn(
    path,
    [...ARGUMENTS, `--user-data-dir=${profile}`, ...(opts.sandbox ? [] : ['--no-sandbox'])],
    {
      cwd: profile,
      // A new environment, so that nothing secret of ours is in it. All files go into the profile.
      env: {
        PATH: process.env.PATH,
        HOME: profile,
        TMPDIR: profile,
        XDG_CONFIG_HOME: profile,
        XDG_CACHE_HOME: profile,
        SystemRoot: process.env.SystemRoot,
        TEMP: profile,
      },
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
    },
  );
  const { pid } = child;
  let said = '';
  child.stderr!.on('data', (chunk: Buffer) => {
    said = (said + chunk).slice(-4000);
  });
  /** Comes after `ended`, with the last of what it said. */
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
  const ended = new Promise<void>((resolve) => {
    child
      .once('exit', () => resolve())
      .once('error', (err) => {
        said = err.message;
        resolve();
      });
  });

  function signalGroup(signal: NodeJS.Signals | 0): boolean {
    if (!pid) return false;
    try {
      return process.kill(process.platform === 'win32' ? pid : -pid, signal);
    } catch {
      return false;
    }
  }
  const removeProfile = () => rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  /** For an exit of this process that does not wait for anything. */
  const onExit = () => {
    signalGroup('SIGKILL');
    removeProfile();
  };
  process.once('exit', onExit);

  const [, , , input, output] = child.stdio as unknown as [null, null, Readable, Writable, Readable];
  const cdp = connect(input, output, opts.onEvent);
  let killed: Promise<void> | undefined;
  const kill = () => {
    killed ??= (async () => {
      signalGroup('SIGKILL');
      cdp.close('The browser was stopped');
      await ended;
      // The rest of the group still writes to the profile until it is gone too.
      for (let i = 0; i < 100 && signalGroup(0); i++) await sleep(20);
      await Promise.race([closed, sleep(500)]);
      process.off('exit', onExit);
      removeProfile();
    })();
    return killed;
  };

  const timer = setTimeout(() => cdp.close('The browser did not answer'), opts.startMs ?? START_MS);
  const cancel = () => cdp.close('The server is stopping');
  opts.signal.addEventListener('abort', cancel, { once: true });
  try {
    if (pid && process.platform !== 'win32') setPriority(pid, 10);
    const { userAgent } = await cdp.send<{ userAgent: string }>('Browser.getVersion');
    return { cdp, userAgent, ended, memory: () => memoryOf(cdp), kill };
  } catch (err) {
    await kill();
    throw new ChromeError(explain(said, err as Error));
  } finally {
    clearTimeout(timer);
    opts.signal.removeEventListener('abort', cancel);
  }
}

function explain(said: string, err: Error): string {
  if (/sandbox/i.test(said)) {
    return (
      'The browser cannot start its sandbox, which keeps scripts of websites away from this server. Run Popbell ' +
      'as a normal user, not as root, and allow user namespaces (see "Pages that need JavaScript" in docs/DEPLOY.md). ' +
      'Only if the whole server runs isolated, for example in its own container: POPBELL_CHROME_NO_SANDBOX=1'
    );
  }
  const lines = said.trim().split('\n');
  const line = lines.find((text) => text.includes('FATAL')) ?? lines.at(-1);
  return `The browser did not start: ${line?.slice(0, 300) || err.message}`;
}

/** Without the program itself and libraries, which all its processes share. */
async function memoryOf(cdp: Cdp): Promise<number | null> {
  if (process.platform !== 'linux') return null;
  const { processInfo } = await cdp.send<{ processInfo: { id: number }[] }>('SystemInfo.getProcessInfo');
  const sizes = await Promise.all(
    processInfo.map(async ({ id }) => {
      const status = await readFile(`/proc/${id}/status`, 'utf8').catch(() => '');
      return [...status.matchAll(/^Rss(?:Anon|Shmem):\s+(\d+) kB/gm)].reduce(
        (sum, m) => sum + Number(m[1]),
        0,
      );
    }),
  );
  return sizes.reduce((sum, size) => sum + size, 0) * 1024;
}

/** Profiles of a server that was killed. The browsers themselves end when their pipes break. */
function removeLeftovers(): void {
  for (const name of readdirSync(tmpdir())) {
    const pid = name.startsWith(PROFILE) ? Number.parseInt(name.slice(PROFILE.length), 10) : 0;
    if (!pid || isAlive(pid)) continue;
    try {
      rmSync(join(tmpdir(), name), { recursive: true, force: true });
    } catch {
      // Left by another user of this machine. It is not in the way.
    }
  }
}

function isAlive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}
