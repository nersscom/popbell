import { execFileSync } from 'node:child_process';
import {
  cpSync,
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
import { afterAll, describe, expect, it } from 'vitest';
import { bundleFiles, runtimeDockerfile, runtimePackage, tar } from '../../../scripts/release.mjs';

const place = mkdtempSync(join(tmpdir(), 'popbell-tar-'));
afterAll(() => rmSync(place, { recursive: true, force: true }));

describe('the image from the sources', () => {
  it('is built with only the files that Docker is given', () => {
    const allowed = readFileSync('.dockerignore', 'utf8').match(/(?<=^!).+/gm);
    const [stage = ''] = readFileSync('Dockerfile', 'utf8').split('AS server');
    const copied = [...stage.matchAll(/^COPY (.+) \S+$/gm)].flatMap(([, files = '']) => files.split(' '));
    const files = copied.map((file) => file.replace('./', ''));
    expect(files).toContain('src');
    const app = join(place, 'app');
    mkdirSync(app);
    for (const file of files) {
      expect(allowed, `${file} in .dockerignore`).toContain(file);
      cpSync(file, join(app, file), { recursive: true });
    }
    symlinkSync(realpathSync('node_modules'), join(app, 'node_modules'));
    execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: app });
    expect(existsSync(join(app, 'dist/server.js'))).toBe(true);
  }, 60_000);
});

describe('the release bundle', () => {
  it('has an image that needs neither the sources nor npm', () => {
    const file = runtimeDockerfile(readFileSync('Dockerfile', 'utf8'));
    expect(file).toContain('COPY dist ./dist\nCOPY package.json ./\n');
    expect(file).not.toMatch(/npm|--from/);
    expect(file.match(/^FROM .*/gm)).toEqual([
      expect.stringMatching(/^FROM \$\{POPBELL_IMAGE_PREFIX\}node:22-slim AS server$/),
      'FROM server AS browser',
      'FROM server',
    ]);
    // Better no release than one without the program.
    expect(() => runtimeDockerfile('FROM node\nCOPY --from=build /app/dist ./dist\n')).toThrow(
      'server stage',
    );
  });

  it('keeps of package.json only what running it takes', () => {
    const { scripts, dependencies } = JSON.parse(
      runtimePackage(JSON.parse(readFileSync('package.json', 'utf8'))),
    );
    expect(Object.keys(scripts)).toEqual(['start']);
    expect(dependencies).toBeUndefined();
  });

  it('has what start.sh and the owner need', () => {
    const paths = [...bundleFiles().keys()];
    expect(paths).toEqual(
      expect.arrayContaining([
        '.env.example',
        'Dockerfile',
        'LICENSE',
        'README.md',
        'README.zh.md',
        'docker-compose.browser.yml',
        'docker-compose.https.yml',
        'docker-compose.yml',
        'docs/DEPLOY.md',
        'docs/DEPLOY.zh.md',
        'package.json',
        'start.sh',
      ]),
    );
    expect(paths.at(-1)).toBe('SHA256SUMS');
    expect(paths.filter((path) => /^(\.env|data|src|tests|node_modules)(\/|$)/.test(path))).toEqual([]);
  });

  it('leaves out the Compose file of whoever packs it', () => {
    const app = join(place, 'own');
    mkdirSync(app);
    for (const file of ['Dockerfile', 'package.json', 'docker-compose.yml', 'docker-compose.https.yml'])
      cpSync(file, join(app, file));
    writeFileSync(join(app, 'docker-compose.override.yml'), 'services: {}\n');
    const before = process.cwd();
    process.chdir(app);
    try {
      const paths = [...bundleFiles().keys()];
      expect(paths).toContain('docker-compose.https.yml');
      expect(paths).not.toContain('docker-compose.override.yml');
    } finally {
      process.chdir(before);
    }
  });

  it('unpacks with tar, and is the same archive each time', () => {
    const files = new Map([
      ['start.sh', Buffer.from('#!/bin/sh\n')],
      ['文件/empty', Buffer.alloc(0)],
      ['dist/x'.padEnd(80, 'x'), Buffer.alloc(1024, 'a')],
    ]);
    expect(tar(files).equals(tar(files))).toBe(true);
    writeFileSync(join(place, 'x.tar'), tar(files));
    execFileSync('tar', ['xf', 'x.tar'], { cwd: place });
    for (const [path, data] of files) {
      expect(readFileSync(join(place, 'popbell', path)).equals(data), path).toBe(true);
    }
    expect(statSync(join(place, 'popbell/start.sh')).mode & 0o111).toBe(0o111);
    expect(() => tar(new Map([['x'.repeat(100), Buffer.alloc(0)]]))).toThrow('Too long');
  });
});
