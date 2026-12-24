import type { Hono } from 'hono';
import type { AdminMe } from '../../../src/shared/api.ts';

/** A signed-in browser. */
export class Client {
  readonly cookies = new Map<string, string>();
  readonly base: string = '/admin/api/';
  csrf = '';
  constructor(readonly app: Hono) {}

  get cookie(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  async send(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await this.app.request(`${this.base}${path}`, {
      method,
      headers: {
        ...(body !== undefined && !(body instanceof FormData) && { 'Content-Type': 'application/json' }),
        ...(this.cookie && { Cookie: this.cookie }),
        ...(this.csrf && { 'X-Popbell-CSRF': this.csrf }),
        ...headers,
      },
      body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
    });
    for (const header of res.headers.getSetCookie()) {
      const [, name = '', value = ''] = header.match(/^([^=]+)=([^;]*)/) ?? [];
      this.cookies.set(name, value);
    }
    return res;
  }

  /** Expects success and returns the JSON. */
  async ok<T = Record<string, never>>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.send(method, path, body);
    const json = await res.json();
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(json)}`);
    return json as T;
  }

  async signIn(path: 'login' | 'setup' | 'join', body: unknown): Promise<this> {
    this.csrf = (await this.ok<AdminMe>('POST', path, body)).csrf!;
    return this;
  }
}

export const status = async (res: Response | Promise<Response>) => (await res).status;

/** "METHOD path" of everything under /admin/api, with x for each parameter. */
export function registeredRoutes(app: Hono): string[] {
  const routes = app.routes.filter((r) => r.path.startsWith('/admin/api/') && r.method !== 'ALL');
  return [
    ...new Set(
      routes.map((r) => `${r.method} ${r.path.slice('/admin/api/'.length).replace(/:[^/]+/g, 'x')}`),
    ),
  ];
}
