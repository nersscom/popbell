/**
 * Packs the built server into release/popbell-<version>.tar.gz. It runs with nothing but Node, or with Docker
 * and no download of npm packages. The same sources give the same archive, whoever packs it.
 */
import { createHash } from 'node:crypto';
import { existsSync, globSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { pkg } from './build.mjs';

/** No version in it: a new version unpacked in the same place finds .env and data/ of the old one. */
const ROOT = 'popbell';
/** The archive is for everybody and is under the license in it. An add-on goes its own way, with its documents. */
const LEFT_OUT = ['**/node_modules/**', '**/enterprise/**'];
const COPIED = [
  'dist/**',
  'integrations/**',
  'docs/**',
  'start.sh',
  // Each by its name: docker-compose.override.yml belongs to whoever runs the server and may hold keys.
  'docker-compose.yml',
  'docker-compose.browser.yml',
  'docker-compose.https.yml',
  '.env.example',
  'README*.md',
  'CHANGELOG.md',
  'CONTRIBUTING.md',
  'SECURITY.md',
  'LICENSE',
];

/** The same image as from the sources, except that dist/ is there already. */
export function runtimeDockerfile(dockerfile) {
  const from = dockerfile.search(/^# dist\/ is self-contained/m);
  if (from < 0) throw new Error('Dockerfile: the comment that starts the server stage is missing');
  const stages = dockerfile.slice(from).replaceAll('COPY --from=build /app/', 'COPY ');
  if (/build/.test(stages.replace(/^#.*$/gm, ''))) throw new Error('Dockerfile: still needs the build stage');
  return `# Can be set in .env when Docker Hub is slow: see .env.example.\nARG POPBELL_IMAGE_PREFIX=\n${stages}`;
}

/** Without what only development needs. "type" makes dist/server.js a module. */
export function runtimePackage({ name, version, description, type, license, engines, scripts }) {
  const runtime = {
    name,
    version,
    description,
    type,
    license,
    engines,
    scripts: { start: scripts.start },
  };
  return `${JSON.stringify(runtime, null, 2)}\n`;
}

/** Path → content, sorted by path. */
export function bundleFiles() {
  const files = new Map([
    ['Dockerfile', Buffer.from(runtimeDockerfile(readFileSync('Dockerfile', 'utf8')))],
    ['.dockerignore', Buffer.from('*\n!dist\n!package.json\n')],
    ['package.json', Buffer.from(runtimePackage(pkg))],
  ]);
  for (const path of globSync(COPIED, { exclude: LEFT_OUT }))
    if (statSync(path).isFile()) files.set(path, readFileSync(path));
  // The website brings its pictures in dist/. These are the ones that the documents show.
  const documents = [...files].filter(([path]) => path.endsWith('.md')).map(([, data]) => data.toString());
  for (const [path] of documents.join('\n').matchAll(/website\/images\/[\w/-]+\.(webp|png)/g))
    files.set(path, readFileSync(path));
  const sorted = [...files].sort(([a], [b]) => (a < b ? -1 : 1));
  const sums = sorted.map(([path, data]) => `${sha256(data)}  ${path}\n`).join('');
  return new Map([...sorted, ['SHA256SUMS', Buffer.from(sums)]]);
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/**
 * A moment between 2000 and 2020 that depends only on the content. Docker takes a file with the same size and time for
 * unchanged: with one time for all, an upgrade would keep the old package.json, whose size never changes.
 */
const timeOf = (data) => 946_684_800 + (Number.parseInt(sha256(data).slice(0, 8), 16) % 631_152_000);

/** The tar format of 1988, which every system reads. Owner and order are fixed, and the time follows from the content. */
export function tar(files) {
  const blocks = [];
  for (const [path, data] of files) {
    const name = `${ROOT}/${path}`;
    if (Buffer.byteLength(name) > 100) throw new Error(`Too long for the archive: ${name}`);
    const header = Buffer.alloc(512);
    header.write(name, 0);
    header.write(path.endsWith('.sh') ? '0000755\0' : '0000644\0', 100);
    header.write('0000000\0', 108);
    header.write('0000000\0', 116);
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124);
    header.write(`${timeOf(data).toString(8).padStart(11, '0')}\0`, 136);
    header.write('        ', 148);
    header.write('0', 156);
    header.write('ustar\x0000', 257);
    header.write(
      `${header
        .reduce((sum, byte) => sum + byte, 0)
        .toString(8)
        .padStart(6, '0')}\0 `,
      148,
    );
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}

if (import.meta.main) {
  if (!existsSync('dist/server.js')) throw new Error('Run `npm run build` first');
  const files = bundleFiles();
  const archive = gzipSync(tar(files), { level: 9 });
  const name = `${ROOT}-${pkg.version}.tar.gz`;
  mkdirSync('release', { recursive: true });
  writeFileSync(`release/${name}`, archive);
  writeFileSync(`release/${name}.sha256`, `${sha256(archive)}  ${name}\n`);
  console.log(`release/${name}`.padEnd(40), `${files.size} files, ${(archive.length / 1024).toFixed(0)} KB`);
}
