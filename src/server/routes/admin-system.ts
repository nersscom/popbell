import { constants } from 'node:fs';
import { access, statfs } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { Hono } from 'hono';
import { type AdminSystem, type DeploymentFacts, STREAM_TEST, type VerifyFiles } from '../../shared/api.ts';
import { readVerifyFiles, saveVerifyFiles } from '../channels/verify-files.ts';
import type { Services } from '../contracts.ts';
import { isPublicAddress } from '../security/address.ts';
import { clientIp } from '../security/client-ip.ts';
import { isHttps, requestOrigin } from '../security/origin.ts';
import { type AdminEnv, readJson } from './admin-input.ts';
import { dataFrame, eventStream } from './sse.ts';

export function systemRoutes({ config, db, knowledge, log }: Services): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();
  app.get('/system', (c) => c.json<AdminSystem>({ browser: knowledge.browser() }));

  app.get('/system/verify-files', (c) => c.json<VerifyFiles>({ files: readVerifyFiles(db) }));
  app.put('/system/verify-files', async (c) =>
    c.json<VerifyFiles>({ files: saveVerifyFiles(db, (await readJson(c)).files) }),
  );

  app.get('/system/deployment', async (c) => {
    const entries = (c.req.header('x-forwarded-for') ?? '').split(',').filter((entry) => entry.trim());
    // For IPv6 the limits count the network: "2001:db8:1:2::/64".
    const client = clientIp(c, config).replace(/\/64$/, '');
    return c.json<DeploymentFacts>({
      publicUrl: config.publicUrl || null,
      origin: requestOrigin(c, config),
      https: isHttps(c, config),
      trustProxy: config.trustProxy,
      forwardedFor: entries.length,
      client: isPublicAddress(client) ? 'public' : 'private',
      dataWritable: await access(config.dataDir, constants.W_OK).then(
        () => true,
        () => false,
      ),
      freeDisk: await statfs(config.dataDir).then(
        (disk) => disk.bavail * disk.bsize,
        () => null,
      ),
      browser: knowledge.browser(),
    });
  });

  app.get('/system/stream-test', (c) => {
    const gone = new AbortController();
    return eventStream(c, log, testFrames(gone.signal), gone, { frame: dataFrame });
  });
  return app;
}

/** A proxy that collects the answer before it passes it on delivers all of them at once. */
async function* testFrames(gone: AbortSignal): AsyncGenerator<number> {
  for (let n = 1; n <= STREAM_TEST.frames; n++) {
    if (n > 1) await sleep(STREAM_TEST.everyMs);
    if (gone.aborted) return;
    yield n;
  }
}
