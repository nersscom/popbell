import type { ButtonHTMLAttributes, ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { describeError, t } from '../i18n/index.ts';
import { passageUrl } from '../lib/address.ts';
import { RequestError } from '../lib/api.ts';
import { callout, toast } from '../lib/store.ts';
import { Icon, type IconName } from './Icon.tsx';

type Tone = 'primary' | 'secondary' | 'ghost' | 'danger';

interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'icon'> {
  tone?: Tone;
  icon?: IconName;
  busy?: boolean;
  small?: boolean;
}

/** A busy button keeps its width and ignores clicks. */
export function Button({
  tone = 'secondary',
  icon,
  busy,
  small,
  children,
  class: cls,
  disabled,
  ...rest
}: ButtonProps) {
  const names = ['btn', `btn-${tone}`, small && 'btn-small', busy && 'is-busy', cls]
    .filter(Boolean)
    .join(' ');
  return (
    <button type="button" {...rest} class={names} disabled={disabled || busy} aria-busy={busy}>
      {icon && <Icon name={icon} size={small ? 15 : 16} />}
      {children && <span>{children}</span>}
    </button>
  );
}

export function LinkButton(props: {
  href: string;
  tone?: Tone;
  icon?: IconName;
  small?: boolean;
  /** Opens in a new tab. */
  blank?: boolean;
  children: ComponentChildren;
}) {
  const names = ['btn', `btn-${props.tone ?? 'secondary'}`, props.small && 'btn-small'].filter(Boolean);
  return (
    <a
      class={names.join(' ')}
      href={props.href}
      {...(props.blank && { target: '_blank', rel: 'noopener noreferrer' })}
    >
      {props.icon && <Icon name={props.icon} size={props.small ? 15 : 16} />}
      <span>{props.children}</span>
    </a>
  );
}

export function IconButton({
  icon,
  label,
  onClick,
  class: cls = '',
}: {
  icon: IconName;
  label: string;
  onClick: (event: MouseEvent) => void;
  class?: string;
}) {
  return (
    <button type="button" class={`icon-btn ${cls}`} aria-label={label} title={label} onClick={onClick}>
      <Icon name={icon} />
    </button>
  );
}

/** Opens in a new tab. Only http(s) addresses become links: stored URLs come from visitors. */
export function OutLink({
  url,
  passage,
  children,
}: {
  url: string;
  /** Text on that page to scroll to and mark. */
  passage?: string;
  children: ComponentChildren;
}) {
  if (!/^https?:\/\//i.test(url)) return <span>{children}</span>;
  const href = passage ? passageUrl(url, passage) : url;
  return (
    <a class="out" href={href} target="_blank" rel="noopener noreferrer" title={url}>
      {children}
      <span class="sr">{t.value.common.opensNewTab}</span>
    </a>
  );
}

export function useTitle(title: string): void {
  useEffect(() => {
    document.title = callout.value || `${title} · Popbell`;
  }, [title, callout.value]);
}

export function PageHead({
  title,
  headline,
  intro,
  children,
}: {
  title: string;
  /** Shown in place of the title, which then only names the browser tab. */
  headline?: ComponentChildren;
  intro?: ComponentChildren;
  children?: ComponentChildren;
}) {
  useTitle(title);
  return (
    <header class="page-head">
      <div>
        <h1>{headline || title}</h1>
        {intro && <p class="page-intro">{intro}</p>}
      </div>
      {children && <div class="page-actions">{children}</div>}
    </header>
  );
}

export function Notice({
  tone,
  children,
  action,
}: {
  tone: 'info' | 'warn' | 'error' | 'ok';
  children: ComponentChildren;
  action?: ComponentChildren;
}) {
  const icon = tone === 'info' ? 'info' : tone === 'ok' ? 'check' : 'alert';
  return (
    <div class={`notice notice-${tone}`} role={tone === 'error' ? 'alert' : undefined}>
      <Icon name={icon} size={16} />
      <div class="notice-text">{children}</div>
      {action}
    </div>
  );
}

export function ErrorNotice({ error, retry }: { error: unknown; retry?: () => void }) {
  if (!error) return null;
  // The trial console leaves something out on purpose: nothing is broken, and trying again does not help.
  const leftOut = error instanceof RequestError && error.code === 'read_only';
  return (
    <Notice
      tone={leftOut ? 'info' : 'error'}
      action={
        retry &&
        !leftOut && (
          <Button small onClick={retry}>
            {t.value.common.retry}
          </Button>
        )
      }
    >
      {describeError(error)}
    </Notice>
  );
}

export function Empty({
  icon,
  title,
  children,
  actions,
}: {
  icon: IconName;
  title: string;
  children?: ComponentChildren;
  actions?: ComponentChildren;
}) {
  return (
    <div class="empty">
      <Icon name={icon} size={28} />
      <h2>{title}</h2>
      {children && <p>{children}</p>}
      {actions && <div class="row empty-actions">{actions}</div>}
    </div>
  );
}

/** Placeholder rows; appears after a short delay so fast answers do not flicker. */
export function Skeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div class="skeleton" role="status" aria-label={t.value.common.loading}>
      {Array.from({ length: rows }, (_, i) => (
        <span key={i} />
      ))}
    </div>
  );
}

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string; count?: number }[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset class="segmented">
      <legend class="sr">{label}</legend>
      {options.map((option) => (
        <button
          type="button"
          key={option.value}
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
          {option.count ? <span class="count">{option.count}</span> : null}
        </button>
      ))}
    </fieldset>
  );
}

export function Tabs({
  items,
}: {
  items: { href: string; label: string; active: boolean; count?: number }[];
}) {
  return (
    <nav class="tabs">
      {items.map((item) => (
        <a key={item.href} href={item.href} aria-current={item.active ? 'page' : undefined}>
          {item.label}
          {item.count !== undefined && <span class="count">{item.count}</span>}
        </a>
      ))}
    </nav>
  );
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // The clipboard API is missing on plain http, which is common on a first install.
    const area = document.createElement('textarea');
    area.value = text;
    area.className = 'sr';
    // While a dialog is open, nothing outside it can be selected, and the browser would report success all the same.
    const place = [...document.querySelectorAll<HTMLElement>('dialog[open]')].at(-1) ?? document.body;
    const focused = document.activeElement;
    place.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    if (focused instanceof HTMLElement) focused.focus();
    return ok;
  }
}

export function CopyButton({
  text,
  label,
  tone = 'secondary',
  small,
}: {
  text: string;
  /** What the button says until the text is copied. */
  label?: string;
  tone?: Tone;
  small?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const c = t.value.common;
  return (
    <Button
      tone={tone}
      small={small}
      icon={copied ? 'check' : 'copy'}
      onClick={async () => {
        if (!(await copyText(text))) return toast(c.copyFailed, 'error');
        setCopied(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 2000);
      }}
    >
      {copied ? c.copied : (label ?? c.copy)}
    </Button>
  );
}

export function Snippet({
  code,
  label,
  primary = false,
}: {
  code: string;
  /** Says what is copied, where there is more than one thing to copy. */
  label?: string;
  primary?: boolean;
}) {
  return (
    <div class="snippet">
      <code>{code}</code>
      <CopyButton text={code} label={label} tone={primary ? 'primary' : 'secondary'} />
    </div>
  );
}

/** Several lines of code, with the button in the corner. */
export function CodeBlock({ code, label }: { code: string; label?: string }) {
  return (
    <div class="code-block">
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: long lines scroll sideways, also with the keyboard */}
      <pre tabIndex={0}>
        <code>{code}</code>
      </pre>
      <CopyButton small text={code} label={label} />
    </div>
  );
}
