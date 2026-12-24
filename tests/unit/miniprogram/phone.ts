/** What WeChat gives a mini program, as far as the component uses it. The component itself runs unchanged. */
import { createRequire } from 'node:module';
import { vi } from 'vitest';

const load = createRequire(import.meta.url);
const ROOT = load
  .resolve('../../../integrations/wechat-miniprogram/package.json')
  .replace(/package\.json$/, '');

// The component is plain JavaScript without types, and tests look into its insides.
// biome-ignore lint/suspicious/noExplicitAny: see above
export type Any = any;

/** What wx.request was given, and the handles to answer it. */
export interface Call extends Any {
  path: string;
  body: Any;
  aborted: boolean;
  /** One piece of the body, for requests with enableChunked. */
  piece(data: string | Uint8Array): void;
  success(statusCode: number, data?: unknown): void;
  fail(errMsg?: string): void;
}

export const bytes = (data: string | Uint8Array): ArrayBuffer => {
  const from = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return Uint8Array.from(from).buffer;
};
export const frame = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;

export type Answer = (call: Call) => void;

/**
 * Starts a mini program: a fresh `wx` and freshly loaded modules. `answer` is the server. `storage` can be handed on,
 * for the same phone after a restart.
 */
export function startPhone(answer: Answer, storage = new Map<string, unknown>(), info: object = {}) {
  const calls: Call[] = [];
  const shown = { toasts: [] as string[], menus: [] as Any[], dialogs: [] as Any[], copied: [] as string[] };
  const handlers: Record<string, ((arg?: Any) => void)[]> = {};
  const on = (name: string) => (fn: (arg?: Any) => void) => {
    handlers[name] ??= [];
    handlers[name].push(fn);
  };
  const phone = { theme: 'light', language: 'zh_CN', SDKVersion: '3.8.0', envVersion: 'release', ...info };
  const copy = (value: unknown) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

  vi.stubGlobal('wx', {
    getAppBaseInfo: () => phone,
    getWindowInfo: () => ({ windowHeight: 720, screenHeight: 812, screenTop: 92, statusBarHeight: 47 }),
    getAccountInfoSync: () => ({
      miniProgram: { appId: 'wx0123456789abcdef', envVersion: phone.envVersion },
    }),
    getStorageSync: (key: string) => copy(storage.get(key)) ?? '',
    setStorageSync: (key: string, value: unknown) => void storage.set(key, copy(value)),
    removeStorageSync: (key: string) => void storage.delete(key),
    setStorage: ({ key, data }: Any) => void storage.set(key, copy(data)),
    onAppShow: on('show'),
    onAppHide: on('hide'),
    onNetworkStatusChange: on('network'),
    hideKeyboard() {},
    showToast: ({ title }: Any) => void shown.toasts.push(title),
    showActionSheet: (menu: Any) => void shown.menus.push(menu),
    showModal: (dialog: Any) => void shown.dialogs.push(dialog),
    setClipboardData({ data, success }: Any) {
      shown.copied.push(data);
      success();
    },
    base64ToArrayBuffer: (text: string) => bytes(Buffer.from(text, 'base64')),
    request(options: Any) {
      let onPiece: ((res: { data: ArrayBuffer }) => void) | undefined;
      const call: Call = {
        ...options,
        path: String(options.url).replace(/^.*\/v1\//, ''),
        body: JSON.parse(options.data),
        aborted: false,
        piece: (data) => void (!call.aborted && onPiece?.({ data: bytes(data) })),
        success(statusCode, data) {
          // With responseType "arraybuffer", errors come as bytes too.
          const body =
            options.responseType && !(data instanceof ArrayBuffer)
              ? bytes(data ? JSON.stringify(data) : '')
              : data;
          if (!call.aborted) options.success({ statusCode, data: body });
        },
        fail: (errMsg = 'request:fail') => void (!call.aborted && options.fail({ errMsg })),
      };
      calls.push(call);
      queueMicrotask(() => answer(call));
      return {
        abort() {
          call.aborted = true;
        },
        onChunkReceived(fn: typeof onPiece) {
          onPiece = fn;
        },
      };
    },
  });

  for (const path of Object.keys(load.cache)) if (path.startsWith(ROOT)) delete load.cache[path];
  return {
    calls,
    shown,
    storage,
    phone,
    /** The bodies of the requests to one endpoint. */
    sent: (path: string) => calls.filter((call) => call.path === path).map((call) => call.body),
    emit: (name: string, arg?: unknown) => {
      for (const fn of handlers[name] ?? []) fn(arg);
    },
    require: (path: string): Any => load(`${ROOT}popbell/${path}`),
    mount: (path: string, properties: object = {}) => mount(`${ROOT}popbell/${path}`, properties),
  };
}

/** Puts `value` where a setData path such as "groups[2].turns[1]" points. */
export function put(data: Any, path: string, value: unknown): void {
  const steps = path.replace(/\[(\d+)\]/g, '.$1').split('.');
  const last = steps.pop() as string;
  let at = data;
  for (const step of steps) at = at[step];
  at[last] = value;
}

/** Runs one component, without its WXML: `data` is what the page would draw. */
function mount(path: string, properties: Any) {
  let definition: Any;
  vi.stubGlobal('Component', (given: Any) => {
    definition = given;
  });
  delete load.cache[load.resolve(path)];
  load(path);

  const data: Any = structuredClone(definition.data);
  const props: Any = {};
  for (const [name, type] of Object.entries<Any>(definition.properties)) {
    const empty = { String: '', Number: 0, Boolean: false, Object: null }[
      (type.type ?? type).name as 'String'
    ];
    props[name] = properties[name] ?? type.value ?? empty;
  }
  const patches: object[] = [];
  const events: { name: string; detail: Any }[] = [];
  const observe = (changed: string[]) => {
    for (const [names, fn] of Object.entries<Any>(definition.observers ?? {})) {
      const watched = names.split(',').map((name) => name.trim());
      if (watched.some((name) => changed.includes(name)))
        fn.apply(
          it,
          watched.map((name) => props[name]),
        );
    }
  };
  const it: Any = {
    ...definition.methods,
    data: new Proxy(data, { get: (_, name) => (name in props ? props[name] : data[name as string]) }),
    properties: props,
    /** What the WXML can show. */
    names: Object.keys({ ...definition.data, ...props }),
    patches,
    events,
    setData(patch: object, done?: () => void) {
      // The real one serializes, so nothing in the view is shared with the program.
      const copy = structuredClone(patch);
      patches.push(copy);
      for (const [path, value] of Object.entries(copy)) put(data, path, value);
      if (done) queueMicrotask(() => done.call(it));
    },
    triggerEvent: (name: string, detail: unknown) => void events.push({ name, detail }),
    createSelectorQuery() {
      let found = (_box: object) => {};
      const query = {
        select: () => query,
        boundingClientRect(fn: typeof found) {
          found = fn;
          return query;
        },
        exec: () => found({ height: 400 }),
      };
      return query;
    },
    selectComponent: () => null,
    set(next: object) {
      Object.assign(props, next);
      observe(Object.keys(next));
    },
    hidePage: () => definition.pageLifetimes.hide.call(it),
    showPage: () => definition.pageLifetimes.show.call(it),
    remove: () => definition.lifetimes.detached.call(it),
  };
  definition.lifetimes.attached?.call(it);
  return it;
}
