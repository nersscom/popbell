import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SHELLS, world } from './world.ts';

const EXAMPLE = readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8');
/** The settings in effect, without comments. */
const settings = (env: string) => env.split('\n').filter((line) => /^[A-Z_]+=/.test(line));
const START = ['compose build', 'compose up -d --remove-orphans'];
const HTTPS = ['compose build', 'compose pull caddy', 'compose up -d --remove-orphans'];
const LINK = '/admin/#/setup/setup_Ab-1_z';

describe.each(SHELLS)('start.sh in %s', (shell) => {
  /** Its own df, grep, ip and sleep come first, so they cannot be replaced. */
  const builtIn = shell.startsWith('busybox');
  let w: ReturnType<typeof world>;
  const fresh = () => {
    w = world(shell);
    return w;
  };
  afterEach(() => w.remove());

  it('starts with a domain: certificate, settings and one link to open', () => {
    fresh();
    const { status, stdout, stderr } = w.run(['popbell.example.com']);
    expect(status).toBe(0);
    if (!builtIn) expect(stderr).toBe('');
    expect(w.calls()).toEqual(HTTPS);
    expect(stdout.match(/https?:\/\/\S+/g)).toEqual([`https://popbell.example.com${LINK}`]);
    expect(w.env().startsWith(EXAMPLE)).toBe(true);
    expect(w.envMode()).toBe('600');
    expect(settings(w.env())).toEqual([
      'POPBELL_PUBLIC_URL=https://popbell.example.com',
      'POPBELL_TRUST_PROXY=1',
      'COMPOSE_FILE=docker-compose.yml:docker-compose.https.yml',
    ]);
  });

  it('runs again without options as it was, although its own Caddy holds the ports', () => {
    fresh().run(['popbell.example.com']);
    w.calls();
    const before = w.env();
    w.state(
      'listening',
      'LISTEN 0 9 0.0.0.0:80 0.0.0.0:*\nLISTEN 0 9 *:443 *:* users:(("docker-proxy",pid=7))\n',
    );
    w.state('state', 'login\n');
    const { status, stdout } = w.run();
    expect(status).toBe(0);
    expect(w.calls()).toEqual(HTTPS);
    expect(w.env()).toBe(before);
    expect(stdout).toContain('  https://popbell.example.com/admin/\n');
  });

  it('is a trial on this machine without a domain, and says how to reach it over SSH', () => {
    fresh();
    const { status, stdout } = w.run();
    expect(status).toBe(0);
    expect(w.calls()).toEqual(START);
    expect(stdout).toContain(`http://localhost:8787${LINK}`);
    expect(stdout).not.toContain('ssh');
    expect(w.env()).toBe(EXAMPLE);
    expect(w.run([], { SSH_CONNECTION: '192.0.2.1 5 192.0.2.2 22' }).stdout).toContain(
      'ssh -L 8787:localhost:8787 ',
    );
  });

  it('changes only its own lines in the .env of the owner', () => {
    fresh();
    const own = [
      '# my notes: POPBELL_PUBLIC_URL=https://old.example.com',
      'POPBELL_LLM_API_KEY="a b#c$d\\e"',
      "export POPBELL_PUBLIC_URL='https://old.example.com'   # since May",
      '#POPBELL_TRUST_PROXY=0',
      'POPBELL_TRUST_PROXY=2',
      '',
      'COMPOSE_FILE=docker-compose.yml:mine.yml',
      '  POPBELL_DEMO = 0',
      'LAST=no newline',
    ];
    w.writeEnv(own.join('\n'));
    expect(
      w.run(['popbell.example.com', '--browser', '--demo', '--mirror', 'https://m.example.com/']).status,
    ).toBe(0);
    const lines = w.env().split('\n');
    expect(lines.slice(0, 9)).toEqual(
      own
        .with(2, 'POPBELL_PUBLIC_URL=https://popbell.example.com')
        .with(
          6,
          'COMPOSE_FILE=docker-compose.yml:docker-compose.https.yml:docker-compose.browser.yml:mine.yml',
        )
        .with(7, 'POPBELL_DEMO=1'),
    );
    expect(lines.slice(9)).toEqual([
      '',
      expect.stringMatching(/^# ---- Set by start\.sh/),
      '',
      'POPBELL_IMAGE_PREFIX=m.example.com/library/',
      '',
    ]);
    expect(w.envMode()).toBe('600');
  });

  it('sets up the website of the project behind the proxy of its server', () => {
    fresh();
    const run = w.run(['--website', '--behind-proxy', 'https://popbell.example.com']);
    expect(run.status).toBe(0);
    expect(settings(w.env())).toContain('POPBELL_WEBSITE=1');
    expect(settings(w.env())).toContain('POPBELL_PUBLIC_URL=https://popbell.example.com');
    expect(run.stdout).toContain('/try/');
  });

  it('keeps an override file in use that Compose would otherwise have found by itself', () => {
    fresh().command('override', '');
    w.run(['--port', '9000']);
    expect(settings(w.env())).toEqual(['POPBELL_PORT=9000']);
    w.remove();
    fresh();
    w.run(); // makes the directory look used
    w.command('../../docker-compose.override.yml', '');
    w.run(['popbell.example.com']);
    expect(settings(w.env())).toContain(
      'COMPOSE_FILE=docker-compose.yml:docker-compose.https.yml:docker-compose.override.yml',
    );
  });

  it('uses the Compose file of an add-on as long as it is there', () => {
    fresh();
    const file = join(w.dir, 'docker-compose.addon.yml');
    writeFileSync(file, 'services: {}\n');
    w.run(['popbell.example.com']);
    w.run();
    const files = 'COMPOSE_FILE=docker-compose.yml:docker-compose.https.yml';
    expect(settings(w.env())).toContain(`${files}:docker-compose.addon.yml`);
    rmSync(file);
    w.run();
    expect(settings(w.env())).toContain(files);
  });

  it('understands a domain however it was pasted', () => {
    for (const pasted of [
      'https://Popbell.Example.com/',
      'http://popbell.example.com/admin?x=1',
      'Popbell.example.COM.',
    ]) {
      fresh();
      expect(w.run([pasted]).status, pasted).toBe(0);
      expect(settings(w.env())[0], pasted).toBe('POPBELL_PUBLIC_URL=https://popbell.example.com');
      w.remove();
    }
    fresh();
  });

  it('refuses what cannot get a certificate, and what is no option', () => {
    fresh();
    const refused: [string[], RegExp][] = [
      [['203.0.113.9'], /is an IP address/],
      [['popbell.example.com:8443'], /Leave out the port/],
      [['localhost'], /does not look like a domain/],
      [['popbell.example.com$(touch hacked)'], /does not look like a domain/],
      [["popbell.example.com'"], /does not look like a domain/],
      [['popbell.example.com\nPOPBELL_DEMO=1'], /does not look like a domain/],
      [['--npm-registry', 'npm.example.com'], /starts with https/],
      [['a.example.com', 'b.example.com'], /one too many/],
      [['popbell.example.com', '--port', '9000'], /no use for --port/],
      [['--port', '70000'], /from 1 to 65535/],
      [['--port'], /needs a value/],
      [['--behind-proxy', 'https://example.com/popbell'], /without a path/],
      [['--fast'], /no option --fast/],
      [['popbell.example.com', '--no-docker'], /--no-docker --behind-proxy https:\/\/popbell\.example\.com/],
    ];
    for (const [args, message] of refused) {
      const { status, stderr } = w.run(args);
      expect(stderr, args.join(' ')).toMatch(message);
      expect(status).toBe(1);
    }
    expect(w.calls()).toEqual([]);
    expect(w.has('.env')).toBe(false);
    expect(w.has('hacked')).toBe(false);
  });

  it('names the program on a port that is taken, before it changes anything', () => {
    fresh().state('listening', 'LISTEN 0 511 [::]:443 [::]:* users:(("nginx",pid=81,fd=6))\n');
    const https = w.run(['popbell.example.com']);
    expect(https.status).toBe(1);
    expect(https.stderr).toContain('Port 443 is in use by nginx');
    expect(https.stderr).toContain('./start.sh --behind-proxy https://popbell.example.com');
    w.state('listening', 'LISTEN 0 511 127.0.0.1:8787 0.0.0.0:*\nLISTEN 0 9 0.0.0.0:18788 0.0.0.0:*\n');
    expect(w.run().stderr).toMatch(/Port 8787 is in use by another program[\s\S]*--port 8788/);
    // What Node 24 calls itself.
    w.state('listening', 'LISTEN 0 511 *:8787 *:* users:(("MainThread",pid=81,fd=21))\n');
    expect(w.run().stderr).toContain('Port 8787 is in use by node.');
    expect(w.has('.env')).toBe(false);
    expect(w.run(['--port=8788']).status).toBe(0);
    expect(settings(w.env())).toEqual(['POPBELL_PORT=8788']);
  });

  it('says what is wrong with Docker and what to do', () => {
    fresh().state('docker-error', 'permission denied while trying to connect to the Docker daemon socket');
    expect(w.run().stderr).toMatch(/may not use Docker[\s\S]*sudo \.\/start\.sh/);
    w.state('docker-error', 'Cannot connect to the Docker daemon. Is the docker daemon running?');
    expect(w.run().stderr).toMatch(/not running[\s\S]*systemctl enable --now docker/);
    w.command('docker', DOCKER_WITHOUT_COMPOSE);
    expect(w.run().stderr).toContain('This machine has none.');
    for (const [version, fine] of [
      ['2.24.3', false],
      ['v2.24.4', true],
      ['5.0.1', true],
      ['2.9.0', false],
      ['2.40.3-desktop.1', true],
    ]) {
      w.command('docker', `[ "$2" != version ] || echo ${version}\n[ "$*" != "compose build" ]`);
      expect(w.run().stderr.includes('or newer is needed'), String(version)).toBe(!fine);
    }
    w.command('docker', 'x');
    w.remove();
    fresh().withoutDocker();
    const missing = w.run();
    expect(missing.status).toBe(1);
    expect(missing.stderr).toMatch(/no Docker on this machine[\s\S]*docs\.docker\.com[\s\S]*--no-docker/);
    expect(w.has('.env')).toBe(false);
  });

  it('names the packages to install', () => {
    fresh().command('docker', DOCKER_WITHOUT_COMPOSE);
    expect(w.run().stderr).toContain('https://docs.docker.com/compose/install/linux/');
    // From Docker's own source of packages.
    w.command('dpkg-query', '[ "$4" != docker-ce ] || echo "install ok installed"');
    expect(w.run().stderr).toContain('sudo apt install -y docker-compose-plugin docker-buildx-plugin\n');
    if (builtIn) return;
    // "apt install docker.io" brings neither of the two plugins.
    w.command('dpkg-query', 'exit 1');
    w.command('apt', ':');
    w.command('grep', 'case "$*" in "-q ^ID=ubuntu /etc/os-release") exit 0 ;; esac; exit 1');
    const ubuntu = 'sudo apt install -y docker.io docker-compose-v2 docker-buildx\n';
    expect(w.run().stderr).toContain(ubuntu);
    w.withoutDocker();
    expect(w.run().stderr).toMatch(/no Docker on this machine[\s\S]*--no-docker/);
    expect(w.run().stderr).toContain(ubuntu);
  });

  it('asks for the plugin that builds', () => {
    fresh().command('docker', '[ "$1" != buildx ] || exit 1\n[ "$2" != version ] || echo 2.40.3');
    expect(w.run().stderr).toMatch(/buildx is missing[\s\S]*docs\.docker\.com\/build\/install-buildx/);
    expect(w.has('.env')).toBe(false);
  });

  it('only warns about a domain that leads elsewhere or nowhere', () => {
    fresh().state('dns', '203.0.113.9 STREAM popbell.example.com\n');
    const elsewhere = w.run(['popbell.example.com']);
    expect(elsewhere.status).toBe(0);
    expect(elsewhere.stderr).toContain('popbell.example.com leads to 203.0.113.9');
    w.state('dns', '');
    const nowhere = w.run(['popbell.example.com']);
    expect(nowhere.status).toBe(0);
    expect(nowhere.stderr).toContain('Add an A record');
  });

  it.skipIf(builtIn)('needs 2 GB for the first installation, but not to start again', () => {
    fresh().state('free-kb', '1500000');
    expect(w.run()).toMatchObject({ status: 1, stderr: expect.stringContaining('Only 1464 MB are left') });
    expect(w.has('.env')).toBe(false);
    w.state('free-kb', '9000000');
    w.run();
    w.state('free-kb', '1500000');
    expect(w.run()).toMatchObject({ status: 0, stderr: expect.stringContaining('Only 1464 MB are left') });
  });

  it('leaves a running service alone when the build fails', () => {
    fresh().state('offline', '');
    const { status, stderr } = w.run();
    expect(status).toBe(1);
    expect(stderr).toMatch(/--mirror \S+ --npm-registry/);
    expect(w.calls()).toEqual(['compose build']);
  });

  it('does not keep an address that nothing could be downloaded from', () => {
    fresh().state('offline', '');
    const [mirror, registry] = ['--mirror', '--npm-registry'];
    expect(w.run([mirror, 'typo.example.com', registry, 'https://typo.example.com/', '--demo']).status).toBe(
      1,
    );
    expect(w.env()).not.toContain('typo');
    expect(settings(w.env())).toContain('POPBELL_DEMO=1');
  });

  it.skipIf(builtIn)('says why there is no certificate yet, and which link will work', () => {
    fresh().state('no-certificate', '');
    const { status, stderr } = w.run(['popbell.example.com']);
    expect(status).toBe(1);
    expect(stderr).toContain("Cannot issue for 'popbell.example.com': NXDOMAIN");
    expect(stderr).toContain(`https://popbell.example.com${LINK}`);
  });

  it('works behind a proxy of the owner, and says when that proxy is not ready', () => {
    fresh();
    const { status, stdout } = w.run([
      '--behind-proxy',
      'HTTPS://popbell.example.com:8443/',
      '--port',
      '9000',
    ]);
    expect(status).toBe(0);
    expect(w.calls()).toEqual(START);
    expect(settings(w.env())).toEqual([
      'POPBELL_PUBLIC_URL=https://popbell.example.com:8443',
      'POPBELL_TRUST_PROXY=1',
      'POPBELL_PORT=9000',
    ]);
    expect(stdout).toContain('http://127.0.0.1:9000');
    expect(stdout).toContain(`https://popbell.example.com:8443${LINK}`);
    w.state('proxied', '');
    expect(w.run().stdout).not.toContain('does not lead here yet');
  });

  it('goes back to a trial with --local', () => {
    fresh().run(['popbell.example.com', '--browser']);
    w.calls();
    const { stdout } = w.run(['--local']);
    expect(w.calls()).toEqual(START);
    expect(settings(w.env())).toEqual([
      'POPBELL_PUBLIC_URL=',
      'POPBELL_TRUST_PROXY=0',
      'COMPOSE_FILE=docker-compose.yml:docker-compose.browser.yml',
    ]);
    expect(stdout).toContain('http://localhost:8787/');
  });

  it('forgets the certificate when it goes on without Docker', () => {
    fresh().run(['popbell.example.com']);
    // Starts nothing here: there is no dist/. But the choice is saved before that.
    w.command('npm', 'exit 1');
    w.command('../../src', '');
    w.run(['--no-docker', '--behind-proxy', 'https://popbell.example.com']);
    expect(settings(w.env())).toEqual(
      expect.arrayContaining(['POPBELL_RUNTIME=node', 'POPBELL_HOST=127.0.0.1']),
    );
    expect(w.run(['popbell.example.com']).stderr).toContain('This installation runs without Docker');
    expect(w.run(['status']).stdout).toContain('Not running');
  });

  it('refuses a Node that is too old, or that npm would refuse, before it changes anything', () => {
    for (const version of ['20.19.0', '22.19.0', '23.11.0', '24.6.0', '25.9.0']) {
      fresh().command('node', `echo ${version}`);
      const { status, stderr } = w.run(['--no-docker']);
      expect(stderr, version).toContain(`This machine has ${version}.`);
      expect(status).toBe(1);
      expect(w.has('.env')).toBe(false);
      w.remove();
    }
    fresh();
  });

  it('speaks Chinese to a Chinese terminal that can show it', () => {
    fresh().state('listening', 'LISTEN 0 511 0.0.0.0:80 0.0.0.0:* users:(("nginx",pid=81,fd=6))\n');
    const chinese = w.run(['popbell.example.com'], { LANG: 'zh_CN.UTF-8' });
    expect(chinese.stderr).toContain('端口 80 已经被 nginx 占用');
    expect(w.run(['popbell.example.com'], { LANG: 'zh_CN.GBK' }).stderr).toContain('Port 80');
    expect(w.run(['help'], { LC_ALL: 'zh_CN.utf8' }).stdout).toContain('用法');
    expect(w.run(['--help']).stdout).toMatch(/^Usage/);
  });

  it('stops, and tells the state', () => {
    fresh().run();
    w.calls();
    expect(w.run(['status']).stdout).toContain('Running: http://localhost:8787/admin/');
    expect(w.run(['stop']).status).toBe(0);
    expect(w.calls()).toEqual(['compose stop']);
  });
});

const DOCKER_WITHOUT_COMPOSE =
  '[ "$1" != compose ] || { echo "unknown command: docker compose" >&2; exit 1; }';

describe('the texts of start.sh', () => {
  const script = readFileSync(new URL('../../../start.sh', import.meta.url), 'utf8');

  it('come in both languages, without exclamation marks', () => {
    expect(script).not.toMatch(/！|\p{L}!(?=['"\s])/u);
  });

  // The sh of macOS is bash 3.2, which takes the first byte of "，" for a part of the name, in both languages.
  it('put braces around a variable in front of a Chinese character', () => {
    expect(script.match(/\$[A-Za-z_]\w*\P{ASCII}/gu)).toBeNull();
  });
});
