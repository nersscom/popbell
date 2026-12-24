import {
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { gzipSync } from 'node:zlib';
import * as esbuild from 'esbuild';
import { buildGuides } from './guides.mjs';
import { zip } from './zip.mjs';

export const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const define = { __POPBELL_VERSION__: JSON.stringify(pkg.version) };

/** The widget puts its CSS into a shadow root, so it is imported as a minified string. */
const cssText = {
  name: 'css-text',
  setup(build) {
    build.onLoad({ filter: /\.css$/ }, async (args) => {
      const { code } = await esbuild.transform(readFileSync(args.path, 'utf8'), {
        loader: 'css',
        minify: true,
        target: build.initialOptions.target,
      });
      return { contents: code.trim(), loader: 'text', watchFiles: [args.path] };
    });
  },
};

/** One self-contained server file plus static assets: production needs only Node, no node_modules. */
export const targets = {
  server: {
    entryPoints: { server: 'src/server/index.ts', 'file-worker': 'src/server/knowledge/files/worker.ts' },
    outdir: 'dist',
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    splitting: true,
    chunkNames: 'chunks/[name]-[hash]',
    define,
    banner: {
      js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
    },
  },
  widget: {
    entryPoints: { popbell: 'src/widget/index.ts' },
    outdir: 'dist/public',
    bundle: true,
    minify: true,
    platform: 'browser',
    target: ['es2020', 'chrome87', 'safari14.1', 'firefox78'],
    // Chrome has had `?.` since version 80. Until 91 it failed only with spread arguments, which the widget avoids.
    supported: { 'optional-chain': true },
    format: 'iife',
    plugins: [cssText],
    define,
  },
  admin: {
    entryPoints: { app: 'src/admin/main.tsx' },
    outdir: 'dist/public/admin',
    bundle: true,
    minify: true,
    platform: 'browser',
    target: ['es2022'],
    format: 'esm',
    jsx: 'automatic',
    jsxImportSource: 'preact',
    define,
  },
};

/**
 * The add-on, where its sources are: a server bundle of its own and a script for the console, both in dist/enterprise. It says itself
 * how it is built, and gets the version from here, because the server loads it only when the two versions are the same.
 */
export async function addOnTargets() {
  const sources = 'src/enterprise';
  if (!existsSync(`${sources}/build.mjs`)) return {};
  const { serverTarget, consoleTarget } = await import(
    new URL(`../${sources}/build.mjs`, import.meta.url).href
  );
  return {
    ...(existsSync(`${sources}/server/index.ts`) && { addOnServer: serverTarget(define) }),
    ...(existsSync(`${sources}/admin/index.tsx`) && { addOnConsole: consoleTarget(define) }),
  };
}

export function copyStatic() {
  mkdirSync('dist/public/admin', { recursive: true });
  if (existsSync('src/admin/index.html')) cpSync('src/admin/index.html', 'dist/public/admin/index.html');
  if (existsSync('demo')) cpSync('demo', 'dist/public/demo', { recursive: true });
  if (existsSync('website')) {
    // The clip is only for the READMEs, and the guides become pages.
    const filter = (path) => !/clip\.webp$|\.md$/.test(path);
    cpSync('website', 'dist/public/website', { recursive: true, filter });
    buildGuides('website', 'dist/public/website');
  }
  packMiniProgram();
  copyAppSamples();
  copyAgentGuide();
}

/** Served as /agent.md and /agent.zh.md. The links between the two follow the names. */
function copyAgentGuide() {
  for (const name of ['AGENT.md', 'AGENT.zh.md']) {
    const text = readFileSync(`docs/${name}`, 'utf8');
    writeFileSync(
      `dist/public/${name.replace('AGENT', 'agent')}`,
      text.replace(/\]\(AGENT(\.zh)?\.md\)/g, '](agent$1.md)'),
    );
  }
}

/** The mini program component as one download in the console. */
function packMiniProgram() {
  const cwd = 'integrations/wechat-miniprogram';
  const files = globSync('popbell/**', { cwd })
    .filter((path) => statSync(`${cwd}/${path}`).isFile())
    .sort();
  if (!files.length) throw new Error(`${cwd}/popbell is missing`);
  const packed = zip([
    ...files.map((path) => [path, readFileSync(`${cwd}/${path}`)]),
    ['popbell/LICENSE', readFileSync('LICENSE')],
  ]);
  writeFileSync('dist/public/admin/popbell-miniprogram.zip', packed);
}

/** What the console shows for each kind of app. */
function copyAppSamples() {
  const samples = {
    ios: 'ios/ChatViewController.swift',
    android: 'android/ChatActivity.kt',
    harmony: 'harmony/ChatPage.ets',
    flutter: 'flutter/chat_page.dart',
    'react-native': 'react-native/Chat.tsx',
  };
  for (const [name, file] of Object.entries(samples)) {
    cpSync(`integrations/app/${file}`, `dist/public/admin/samples/${name}.txt`);
  }
}

/** Everything from other people that esbuild has put into the output, with the notices that must travel with it. "" for none. */
function thirdPartyNotices(built) {
  const inputs = built.flatMap(({ metafile }) => Object.keys(metafile.inputs));
  const names = new Set(
    inputs.map((path) => path.match(/.*node_modules\/((?:@[^/]+\/)?[^/]+)\//)?.[1]).filter(Boolean),
  );
  if (!names.size) return '';
  const parts = [...names].sort().map((name) => {
    const dir = `node_modules/${name}`;
    const { version, license } = JSON.parse(readFileSync(`${dir}/package.json`, 'utf8'));
    // unpdf contains PDF.js and its decoders, and keeps their licenses in a folder of its own.
    const files = globSync(['LICEN[CS]E*', 'NOTICE*', 'dist/licenses/*'], { cwd: dir }).sort();
    if (!files.length) throw new Error(`${name} comes without a license file`);
    const texts = files.map((file) => `--- ${file}\n\n${readFileSync(`${dir}/${file}`, 'utf8').trim()}\n`);
    return `${'='.repeat(80)}\n${name} ${version} (${license})\n\n${texts.join('\n')}`;
  });
  return `Popbell contains the following software.\n\n${parts.join('\n')}`;
}

export async function build() {
  // A server may be running from dist/ while a new version is built. If that fails, it keeps the old one.
  const before = 'dist.before';
  if (existsSync('dist')) {
    rmSync(before, { recursive: true, force: true });
    renameSync('dist', before);
  }
  try {
    copyStatic();
    const run = (group) =>
      Promise.all(
        Object.values(group).map((t) => esbuild.build({ ...t, metafile: true, logLevel: 'warning' })),
      );
    const [built, added] = await Promise.all([run(targets), run(await addOnTargets())]);
    cpSync('LICENSE', 'dist/LICENSE');
    writeFileSync('dist/THIRD_PARTY_LICENSES.txt', thirdPartyNotices(built));
    const notices = thirdPartyNotices(added);
    if (notices) writeFileSync('dist/enterprise/THIRD_PARTY_LICENSES.txt', notices);
  } catch (error) {
    if (existsSync(before)) {
      rmSync('dist', { recursive: true, force: true });
      renameSync(before, 'dist');
    }
    throw error;
  }
  rmSync(before, { recursive: true, force: true });
  const kb = (f) =>
    `${(statSync(f).size / 1024).toFixed(1)} KB (${(gzipSync(readFileSync(f)).length / 1024).toFixed(1)} KB gzip)`;
  const added = globSync('dist/enterprise/*.js').sort();
  for (const f of ['dist/server.js', 'dist/public/popbell.js', 'dist/public/admin/app.js', ...added])
    console.log(f.padEnd(28), kb(f));
}

if (import.meta.main) await build();
