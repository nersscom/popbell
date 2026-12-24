/** `npm run demo`: builds everything and starts the server with the demo website, whatever the shell. */
import { build } from './build.mjs';

await build();
process.env.POPBELL_DEMO = '1';
await import('../dist/server.js');
