import type { Server } from 'node:http';
import { join } from 'node:path';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { createAdaptorServer } from '@hono/node-server';
import { createApp } from './app.ts';
import { closeAll } from './close.ts';
import { ConfigError, loadConfig } from './config.ts';
import type { Config, Services } from './contracts.ts';
import { startCheckpoints } from './db/checkpoints.ts';
import { type Db, openDb, sqliteIsUsable } from './db/index.ts';
import { DEMOS } from './demo.ts';
import { loadExtension } from './extension/load.ts';
import { indexWords, type LongText } from './knowledge/documents.ts';
import { type Markup, readMarkup } from './knowledge/fetcher.ts';
import { createLogger } from './log.ts';
import { closeInterruptedAnswers, startMaintenance } from './maintenance.ts';
import { removeBackupLeftovers } from './routes/admin-export.ts';
import { createAdminAuth } from './security/admin-auth.ts';
import { CHECK_CONNECTIONS_MS, limitConnections } from './security/connections.ts';
import { seedSite } from './seed.ts';
import { createServices } from './services.ts';
import { startSummaries } from './summary.ts';
import { WEBSITE } from './website.ts';

const SHUTDOWN_MS = 15_000;

async function main(): Promise<void> {
  // Everything written from here on, above all the database, is for this user only.
  process.umask(0o077);
  if (!sqliteIsUsable()) {
    throw new ConfigError(
      `Popbell needs Node 22 (22.20 or later), 24 (24.7 or later) or 26. This is Node ${process.versions.node}.`,
    );
  }
  const config = loadConfig(process.env);
  const log = createLogger();
  const file = join(config.dataDir, 'knowledge.db');
  const db = openDatabase(file);
  const stopCheckpoints = startCheckpoints(db, file, log);

  const services = createServices(config, log, db);
  const { chat, knowledge, live, prep, sites } = services;
  const auth = createAdminAuth(db, config);

  // One forgotten promise must not take every conversation down.
  process.on('unhandledRejection', (err) => {
    log.error('Unhandled rejection', { error: err instanceof Error ? err.stack : String(err) });
  });
  services.extension = await loadExtension(services);

  // Loaded only where it is used: hardly any installation shows the website of the project.
  const trial = config.website
    ? await (await import('./trial/index.ts')).createTrial(config, log)
    : undefined;
  const app = createApp(services, auth, trial);
  const server = createAdaptorServer({
    fetch: app.fetch,
    serverOptions: { connectionsCheckingInterval: CHECK_CONNECTIONS_MS },
  }) as Server;
  limitConnections(server, config, log);
  const stopTimers: (() => void)[] = [];
  let stopping = false;
  const shutdown = async () => {
    // A second Ctrl+C means now.
    if (stopping) process.exit(1);
    stopping = true;
    log.info('Shutting down');
    setTimeout(() => process.exit(1), SHUTDOWN_MS).unref();
    for (const stop of stopTimers) stop();
    server.close();
    await closeAll(log, { chat, live, prep, trial });
    // These last, because the others use them until they have ended.
    const { extension } = services;
    await closeAll(log, { extension: extension ? { close: async () => extension.close?.() } : undefined });
    await closeAll(log, { knowledge });
    server.closeAllConnections();
    await stopCheckpoints();
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await listen(server, config);
  // Only now is it certain that no other copy is still writing answers.
  closeInterruptedAnswers(db);
  removeBackupLeftovers(config.dataDir);
  const shipped = [...(config.website ? [WEBSITE] : []), ...(config.demo ? DEMOS : [])];
  for (const site of shipped) await seedSite(services, site);
  console.log(welcome(services, auth.setupToken, server));
  if (!process.env.POPBELL_HOST?.trim()) {
    log.info(
      'Listening on 127.0.0.1: only this machine can connect. Set POPBELL_HOST=0.0.0.0 to let others in, for example a reverse proxy on another machine.',
    );
  }
  stopTimers.push(
    startMaintenance(db, sites, log, () => services.extension),
    startSummaries(services),
  );
}

function openDatabase(file: string): Db {
  try {
    return openDb(file);
  } catch (err) {
    throw new ConfigError(`Cannot open the database ${file}: ${(err as Error).message}`);
  }
}

function listen(server: Server, { host, port }: Config): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        reject(
          new ConfigError(
            `Port ${port} is already in use, maybe by another copy of Popbell.\nStop that program, or choose another port: POPBELL_PORT=${port + 1}`,
          ),
        );
      } else if (err.code === 'EACCES')
        reject(new ConfigError(`No permission to use port ${port}. Try POPBELL_PORT=8787.`));
      else if (err.code === 'EADDRNOTAVAIL')
        reject(new ConfigError(`This machine has no address ${host}. Check POPBELL_HOST.`));
      else reject(err);
    });
    server.listen(port, host, resolve);
  });
}

/** Tells a first-time operator what to open next. */
function welcome({ config, llm, sites }: Services, setupToken: string | null, server: Server): string {
  const { port } = server.address() as { port: number };
  const local = ['0.0.0.0', '::', '127.0.0.1'].includes(config.host) ? 'localhost' : config.host;
  const base = config.publicUrl || `http://${local}:${port}`;
  const lines = [`Popbell ${config.version} is running / 已启动`, ''];
  if (config.website)
    lines.push('Website / 官网', `  ${base}/`, '', 'Trial console / 试用后台', `  ${base}/try/`, '');
  if (config.demo)
    lines.push(
      'Demo site',
      `  ${base}/demo/`,
      '',
      'Demo site in Chinese / 中文演示网站',
      `  ${base}/demo/zh/`,
      '',
    );
  lines.push('Admin console / 管理后台', `  ${base}/admin/`, '');
  if (setupToken) {
    lines.push(
      'First run: open this one-time link and choose the password',
      '首次使用：打开这个一次性链接，设置管理员密码',
      // Behind the "#", so that the token reaches neither a proxy nor its log.
      `  ${base}/admin/#/setup/${setupToken}`,
      '',
    );
  } else if (sites.list().length === 0) {
    lines.push('Next: sign in and add your website / 下一步：登录后台，添加你的网站', '');
  }
  if (!llm.ready) {
    lines.push(
      'No language model yet: answers quote your pages. Connect one in the console.',
      '还没有接入大模型，现在用原文摘录回答；可在后台接入',
      '',
    );
  }
  return `\n${lines.map((line) => (line ? `  ${line}` : '')).join('\n')}`;
}

if (isMainThread) {
  main().catch((err) => {
    console.error(err instanceof ConfigError ? `\n${err.message}\n` : err);
    process.exit(1);
  });
} else {
  // Started by knowledge/apart.ts for one large page or one long text.
  const task = workerData as Markup | LongText;
  parentPort!.postMessage('html' in task ? readMarkup(task) : await indexWords(task));
}
