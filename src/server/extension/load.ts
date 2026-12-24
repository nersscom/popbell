import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HttpError, type Services } from '../contracts.ts';
import { type Extension, type ExtensionModule, guarded } from './index.ts';

const PATIENCE_MS = 10_000;

/**
 * The add-on in the directory enterprise/ beside the server, or null. Whatever is wrong with it, the server starts without it and
 * says so in the log. Call it before the routes are made and set `services.extension` to the result.
 */
export async function loadExtension(
  services: Services,
  {
    file = join(dirname(services.config.publicDir), 'enterprise', 'server.js'),
    patienceMs = PATIENCE_MS,
  } = {},
): Promise<Extension | null> {
  const { log, config } = services;
  if (!existsSync(file)) return null;
  const { extension: _, ...host } = services;
  let isLate = false;

  const load = async (): Promise<Extension | null> => {
    const module = (await import(pathToFileURL(file).href)) as Partial<ExtensionModule>;
    if (module.version !== config.version) {
      log.warn('The add-on belongs to another version and stays off', {
        version: String(module.version),
        needed: config.version,
      });
      services.extensionProblem = 'version';
      return null;
    }
    if (isLate) return null;
    const made = await module.create!({ ...host, HttpError });
    if (typeof made?.name !== 'string' || typeof made.isActive !== 'function') {
      throw new Error('create() gave no add-on');
    }
    const extension = guarded(made, log);
    if (isLate) await extension.close!();
    return extension;
  };

  let timer: NodeJS.Timeout | undefined;
  const tooLong = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      isLate = true;
      reject(new Error(`It did not start within ${patienceMs / 1000} seconds`));
    }, patienceMs);
  });
  const loading = load();
  // After the time is up nobody else listens to it.
  loading.catch(() => {});
  try {
    const extension = await Promise.race([loading, tooLong]);
    if (extension) log.info('Add-on loaded', { name: extension.name, active: extension.isActive() });
    return extension;
  } catch (err) {
    services.extensionProblem = 'failed';
    log.error('The add-on cannot be started, going on without it', {
      error: err instanceof Error ? (err.stack ?? err.message) : String(err),
    });
    return null;
  } finally {
    clearTimeout(timer);
  }
}
