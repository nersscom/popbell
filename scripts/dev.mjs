import { spawn } from 'node:child_process';
import * as esbuild from 'esbuild';
import { addOnTargets, copyStatic, targets } from './build.mjs';

copyStatic();
const contexts = await Promise.all(
  Object.values({ ...targets, ...(await addOnTargets()) }).map((t) =>
    esbuild.context({ ...t, sourcemap: true, logLevel: 'info' }),
  ),
);
await Promise.all(contexts.map((c) => c.rebuild()));
await Promise.all(contexts.map((c) => c.watch()));
const child = spawn(
  process.execPath,
  ['--watch', '--disable-warning=ExperimentalWarning', 'dist/server.js'],
  {
    stdio: 'inherit',
    env: { POPBELL_DEMO: '1', POPBELL_ALLOW_PRIVATE_NETWORK: '1', ...process.env },
  },
);
const stop = async () => {
  child.kill();
  await Promise.all(contexts.map((c) => c.dispose()));
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
