import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Lang, SiteSettings } from '../../shared/api.ts';
import { palette, type Rgb } from '../../widget/color.ts';
import { addStyles, h, type IconName, icon, mark } from '../../widget/dom.ts';
import { setLang, t as widgetText } from '../../widget/i18n.ts';
import css from '../../widget/styles.css' with { type: 'text' };
import { isHexColor, rgbOf } from '../lib/color.ts';

export interface PreviewProps {
  appearance: SiteSettings['appearance'];
  siteName: string;
  pageName: string;
  /** Questions listed under "about this page" and "often asked". */
  pageQuestions: string[];
  starters: string[];
  proactive: boolean;
  open: boolean;
  /** Used where the setting says "the visitor's". */
  fallback: { lang: Lang; dark: boolean };
}

/** A small browser window, drawn smaller until it fits. On a phone the preview is a phone. */
const STAGE = { width: 900, height: 720 };
const PHONE = { width: 390, height: 720 };
const DOCK = 400;

/** Heights in the widget's style sheet are those of the real window. Here the stage is the window. */
const FIT = `
  @media (min-width: 521px) and (min-height: 461px) {
    .panel { height: 620px; }
    .panel.wide { width: 760px; height: calc(100% - 48px); }
  }`;

/** Ink on paper, which is what the widget uses when a website has no brand colour. */
const NEUTRAL: Record<'light' | 'dark', Rgb> = { light: [32, 33, 36], dark: [236, 236, 233] };
const SURFACE: Record<'light' | 'dark', Rgb> = { light: [255, 255, 255], dark: [28, 28, 29] };

/** A still picture of the widget, made from its own style sheet, icons and texts. Nothing in it can be used. */
export function WidgetPreview(props: PreviewProps) {
  const host = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const measure = () => setWidth(frame.current!.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame.current!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const root = host.current!.shadowRoot ?? host.current!.attachShadow({ mode: 'open' });
    if (!root.adoptedStyleSheets.length) {
      addStyles(root, css);
      addStyles(root, FIT);
    }
    root.replaceChildren(draw(props));
  });
  const phone = matchMedia('(max-width: 520px)').matches;
  const stage = phone ? PHONE : STAGE;
  const scale = width / stage.width;
  const beside = props.open && !phone && props.appearance.view === 'side';
  const room = beside && {
    [props.appearance.position === 'left' ? 'marginLeft' : 'marginRight']: `${DOCK}px`,
  };
  return (
    <div class="preview" ref={frame} style={{ height: `${stage.height * scale}px` }} aria-hidden="true" inert>
      <div
        class="preview-stage"
        style={{ width: `${stage.width}px`, height: `${stage.height}px`, transform: `scale(${scale})` }}
      >
        <div class="preview-page" style={room || undefined}>
          {Array.from({ length: 24 }, (_, i) => (
            <i key={i} />
          ))}
        </div>
        <div class="preview-widget" ref={host} />
      </div>
    </div>
  );
}

function draw({
  appearance,
  siteName,
  pageName,
  pageQuestions,
  starters,
  proactive,
  open,
  fallback,
}: PreviewProps) {
  setLang(appearance.lang === 'auto' ? fallback.lang : appearance.lang);
  const theme = (appearance.theme === 'auto' ? fallback.dark : appearance.theme === 'dark')
    ? 'dark'
    : 'light';
  const accent = isHexColor(appearance.accent) ? rgbOf(appearance.accent) : NEUTRAL[theme];
  const colors = palette(accent, theme === 'dark', SURFACE[theme]);
  const root = h('div', { class: 'popbell', 'data-theme': theme, 'data-side': appearance.position });
  const vars: Record<string, string> = {
    '--pb-a': colors.accent,
    '--pb-ah': colors.accentHover,
    '--pb-on': colors.onAccent,
    '--pb-ai': colors.accentInk,
    '--pb-as': colors.accentSoft,
    '--pb-al': colors.accentLine,
    '--ox': `${appearance.offsetX || 0}px`,
    '--oy': `${appearance.offsetY || 0}px`,
    '--dock': `${DOCK}px`,
  };
  for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
  root.append(
    open
      ? panel(appearance, appearance.title || siteName, pageName, pageQuestions, starters)
      : launcher(appearance, proactive ? (pageQuestions[0] ?? starters[0]) : undefined),
  );
  return root;
}

function launcher(
  { launcher: kind, launcherLabel }: PreviewProps['appearance'],
  question: string | undefined,
) {
  const text = widgetText;
  return h(
    'div',
    { class: 'dock' },
    question &&
      h(
        'div',
        { class: 'tip' },
        h('div', { class: 'tip-q' }, h('p', { class: 'label' }, text.aboutPage), question),
        h('span', { class: 'ib' }, icon('close')),
      ),
    kind === 'bar'
      ? h('div', { class: 'bar' }, h('span', {}, launcherLabel || text.placeholder), h('b', {}, icon('send')))
      : h('div', { class: 'launch' }, mark()),
  );
}

function panel(
  { view, welcome, subtitle, disclosure, showBranding }: PreviewProps['appearance'],
  title: string,
  pageName: string,
  pageQuestions: string[],
  starters: string[],
) {
  const text = widgetText;
  const button = (name: IconName, cls = '') => h('span', { class: `ib ${cls}` }, icon(name));
  const rows = (label: string, questions: string[]) =>
    questions.length > 0 &&
    h(
      'div',
      {},
      h('p', { class: 'label' }, label),
      h(
        'ul',
        { class: 'rows' },
        ...questions.map((q) => h('li', {}, h('div', { class: 'row' }, h('span', {}, q), icon('right')))),
      ),
    );
  return h(
    'section',
    { class: view === 'small' ? 'panel' : `panel ${view}` },
    h(
      'header',
      { class: 'head' },
      h(
        'div',
        { class: 'head-t' },
        h('h2', {}, title),
        h('div', { class: 'now' }, icon('page'), text.onPage, h('span', {}, pageName)),
      ),
      button('more'),
      button(view === 'small' ? 'wide' : 'small', 'size'),
      button('side', view === 'side' ? 'size on' : 'size'),
      button('close'),
    ),
    h(
      'div',
      { class: 'list' },
      h('div', { class: 'hello' }, h('h3', {}, welcome || text.greeting), h('p', {}, subtitle || text.intro)),
      rows(text.aboutPage, pageQuestions),
      rows(text.popular, starters),
    ),
    h(
      'div',
      { class: 'foot' },
      h(
        'div',
        { class: 'box' },
        h(
          'div',
          { class: 'write' },
          h('textarea', { rows: 1, placeholder: text.placeholder }),
          h('button', { class: 'go', disabled: true }, icon('send')),
        ),
      ),
      h(
        'div',
        { class: 'fine' },
        h('span', {}, [text.notice, disclosure].filter(Boolean).join(' · ')),
        showBranding && h('span', {}, 'Popbell'),
      ),
    ),
  );
}
