import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('../../../', import.meta.url).pathname;
const which = (name: string) =>
  execFileSync('sh', ['-c', `command -v ${name} || true`], { encoding: 'utf8' }).trim();

/** Everything that start.sh may use besides Docker. Whatever else this machine has is out of its reach. */
const TOOLS =
  'awk cat chmod cp cut date df dirname grep head id ls mkdir node ps rm sed sort tail touch tr'.split(' ');

/** Answers like Docker, as far as start.sh asks, and writes down what it was told. */
const DOCKER = `#!/bin/sh
echo "$*" >>"$FAKE/calls"
case "$*" in
  'ps -q') [ ! -f "$FAKE/docker-error" ] || { cat "$FAKE/docker-error" >&2; exit 1; } ;;
  'compose version --short') cat "$FAKE/compose-version" ;;
  'compose ps --status running --services') cat "$FAKE/running" 2>/dev/null ;;
  'compose build') [ ! -f "$FAKE/offline" ] ;;
  'compose up'*)
    echo popbell >"$FAKE/running"
    ! grep -q '^COMPOSE_FILE=.*https' .env || echo caddy >>"$FAKE/running" ;;
  'compose logs'*caddy) printf '%s\\n' '{"level":"error","error":"Cannot issue for \\"popbell.example.com\\": NXDOMAIN"}' ;;
  'compose logs'*) cat "$FAKE/server-log" ;;
  *admin/api/me*) cat "$FAKE/state" ;;
  *"host: 'caddy'"*) [ ! -f "$FAKE/no-certificate" ] ;;
  *"answers('http"*) [ -f "$FAKE/proxied" ] ;;
esac
`;

/** The shells of this machine. "sh" is often one of the others. */
export const SHELLS = [
  ...new Map(
    ['dash', 'bash --posix', 'busybox sh', 'sh']
      .map((shell) => [which(shell.split(' ')[0]!), shell] as const)
      .filter(([path]) => path)
      .map(([path, shell]) => [realpathSync(path), shell]),
  ).values(),
];

/** A directory as after "git clone", on a machine that is described with the files in `fake`. */
export function world(shell = 'sh') {
  const dir = mkdtempSync(join(tmpdir(), 'popbell-start-'));
  const fake = join(dir, '.fake');
  const bin = join(fake, 'bin');
  mkdirSync(bin, { recursive: true });
  for (const name of ['start.sh', '.env.example']) copyFileSync(join(root, name), join(dir, name));
  for (const name of TOOLS) symlinkSync(which(name), join(bin, name));

  const state = (name: string, text: string) => writeFileSync(join(fake, name), text);
  const command = (name: string, script: string) => {
    rmSync(join(bin, name), { force: true });
    writeFileSync(join(bin, name), script.startsWith('#!') ? script : `#!/bin/sh\n${script}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  command('docker', DOCKER);
  command('sleep', ':');
  command('ss', 'cat "$FAKE/listening" 2>/dev/null || :');
  command('ip', 'echo "2: eth0 inet 198.51.100.7/24 brd 198.51.100.255 scope global eth0"');
  command('getent', '[ ! -s "$FAKE/dns" ] || { cat "$FAKE/dns"; exit; }; exit 2');
  command(
    'df',
    'printf "Filesystem 1024-blocks Used Available Capacity Mounted\\n/dev/sda1 9 9 $(cat "$FAKE/free-kb") 9%% /\\n"',
  );
  state('compose-version', '2.40.3\n');
  state('dns', '198.51.100.7 STREAM popbell.example.com\n');
  state('free-kb', '9000000');
  state('state', 'setup\n');
  state(
    'server-log',
    '\n  管理后台 / Admin console\n    http://localhost:8787/admin/\n    x/admin/#/setup/setup_Ab-1_z\n',
  );

  const env = join(dir, '.env');
  return {
    dir,
    state,
    command,
    withoutDocker: () => rmSync(join(bin, 'docker')),
    has: (name: string) => existsSync(join(dir, name)),
    env: () => readFileSync(env, 'utf8'),
    envMode: () => (statSync(env).mode & 0o777).toString(8),
    writeEnv: (text: string) => writeFileSync(env, text, { mode: 0o644 }),
    /** What Docker was told to do since the last look, without the questions. */
    calls() {
      const file = join(fake, 'calls');
      const lines = existsSync(file) ? readFileSync(file, 'utf8').split('\n') : [];
      rmSync(file, { force: true });
      return lines.filter((line) => /^compose (build|pull|up|stop|down)/.test(line));
    },
    run(args: string[] = [], over: Record<string, string> = {}) {
      const [program = 'sh', ...options] = shell.split(' ');
      const { status, stdout, stderr } = spawnSync(
        which(program),
        [...options, join(dir, 'start.sh'), ...args],
        {
          cwd: '/',
          env: { PATH: bin, FAKE: fake, LANG: 'en_US.UTF-8', HOME: dir, ...over },
          encoding: 'utf8',
        },
      );
      return { status, stdout, stderr, all: stdout + stderr };
    },
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}
