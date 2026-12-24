import type { ComponentChildren } from 'preact';
import { t } from '../i18n/index.ts';

/*
 * Small drawings of the product's own screens, for the places where a picture explains faster than a paragraph. They
 * carry no words: what they show stands beside them as text, so both languages share one drawing. Colours come from the
 * console's tokens, and yellow means here what it means everywhere: a marked passage, or something that waits for a
 * person.
 */

function Sketch({ w, h, children }: { w: number; h: number; children: ComponentChildren }) {
  return (
    <svg class="sk" viewBox={`0 0 ${w} ${h}`} width={w} height={h} aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

/** A line of text. */
function Bar({ x, y, w, k = 't' }: { x: number; y: number; w: number; k?: string }) {
  return <rect class={k} x={x} y={y} width={w} height={4} rx={2} />;
}

/** What a visitor or a colleague says. */
function Bubble({ x, y, w, k = 'aw' }: { x: number; y: number; w: number; k?: string }) {
  return (
    <>
      <rect class={k} x={x} y={y} width={w} height={15} rx={5} />
      <Bar k="td" x={x + 7} y={y + 5.5} w={w - 14} />
    </>
  );
}

/** The assistant's window with its head. */
function Panel({
  x,
  y,
  w,
  h,
  r = 8,
  children,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  r?: number;
  children: ComponentChildren;
}) {
  return (
    <>
      <rect class="f" x={x} y={y} width={w} height={h} rx={r} />
      <circle class="a" cx={x + 14} cy={y + 14} r={4.5} />
      <Bar k="td" x={x + 24} y={y + 12} w={w * 0.3} />
      <path class="l" d={`M${x} ${y + 27}h${w}`} />
      {children}
    </>
  );
}

function Composer({ x, y, w }: { x: number; y: number; w: number }) {
  return (
    <>
      <rect class="f" x={x} y={y} width={w} height={14} rx={4} />
      <rect class="a" x={x + w - 15} y={y + 3} width={11} height={8} rx={2.5} />
    </>
  );
}

// ---------------------------------------------------------------- prep

function Pages() {
  return (
    <Sketch w={72} h={48}>
      <rect class="f" x={24} y={3} width={34} height={40} rx={3} />
      <rect class="f" x={14} y={7} width={34} height={40} rx={3} />
      <Bar x={20} y={15} w={22} />
      <Bar x={20} y={22} w={17} />
      <Bar x={20} y={29} w={22} />
      <Bar x={20} y={36} w={13} />
    </Sketch>
  );
}

const SQUARES = ['h3', 'h3', 'h2', 'h1', 'h1', 'h2', 'h2', 'h1', 'h0', 'h0', 'h3', 'h1', 'h0'];

function Squares() {
  return (
    <Sketch w={72} h={48}>
      {SQUARES.map((k, i) => (
        <rect
          key={i}
          class={k}
          x={7 + (i % 5) * 12}
          y={7 + Math.floor(i / 5) * 12}
          width={9}
          height={9}
          rx={2}
        />
      ))}
    </Sketch>
  );
}

function Checked() {
  return (
    <Sketch w={72} h={48}>
      <rect class="f" x={6} y={5} width={54} height={38} rx={4} />
      <Bar k="td" x={12} y={12} w={30} />
      <rect class="m" x={11} y={19} width={42} height={9} rx={2} />
      <Bar k="om" x={13} y={21.5} w={38} />
      <Bar x={12} y={33} w={22} />
      <circle class="a" cx={58} cy={38} r={8} />
      <path class="ck" d="M54.2 38.2l2.7 2.7 5-5.4" />
    </Sketch>
  );
}

function Open() {
  return (
    <Sketch w={72} h={48}>
      <rect class="f" x={6} y={5} width={60} height={38} rx={4} />
      <Bar k="td" x={12} y={12} w={36} />
      <rect class="mf" x={12} y={21} width={48} height={15} rx={3} />
      <path class="i" d="M18 25v7" />
    </Sketch>
  );
}

/** What Prep did with the content, in the numbers of this website. */
export function PrepFlow({
  documents,
  total,
  answered,
  needs,
}: {
  documents: string;
  total: string;
  answered: string;
  needs: string | null;
}) {
  const s = t.value.schema.prep;
  return (
    <ol class="flow" aria-label={s.label}>
      <li>
        <Pages />
        <strong>{documents}</strong>
        <span>{s.read(documents)}</span>
      </li>
      <li>
        <Squares />
        <strong>{total}</strong>
        <span>{s.found(total)}</span>
      </li>
      <li>
        <Checked />
        <strong>{answered}</strong>
        <span>{s.answered(answered)}</span>
      </li>
      {needs && (
        <li class="is-open">
          <Open />
          <strong>
            <mark>{needs}</mark>
          </strong>
          <span>{s.needs(needs)}</span>
        </li>
      )}
    </ol>
  );
}

// ---------------------------------------------------------------- live support

function AsksForPerson() {
  return (
    <Sketch w={200} h={132}>
      <Panel x={44} y={6} w={112} h={120}>
        <Bubble x={92} y={42} w={56} />
        <Bar x={54} y={68} w={84} />
        <Bar x={54} y={77} w={58} />
        <rect class="m" x={54} y={94} width={80} height={20} rx={10} />
        <circle class="io" cx={67} cy={101} r={2.6} />
        <path class="io" d="M62.2 109a4.8 4.8 0 0 1 9.6 0" />
        <Bar k="om" x={78} y={102} w={46} />
      </Panel>
    </Sketch>
  );
}

function Queue() {
  return (
    <Sketch w={200} h={132}>
      <rect class="f" x={8} y={10} width={184} height={112} rx={8} />
      <path class="b" d="M16 10h28v112H16a8 8 0 0 1-8-8V18a8 8 0 0 1 8-8z" />
      <Bar k="c" x={16} y={24} w={18} />
      <rect class="c2" x={13} y={36} width={26} height={10} rx={3} />
      <Bar k="c" x={16} y={39} w={14} />
      <Bar k="c" x={16} y={54} w={20} />
      <Bar k="c" x={16} y={66} w={16} />
      <Bar k="td" x={56} y={22} w={44} />
      <rect class="mw" x={54} y={34} width={130} height={30} rx={5} />
      <rect class="m" x={60} y={42} width={14} height={14} rx={3} />
      <Bar k="td" x={82} y={43} w={50} />
      <Bar x={82} y={52} w={34} />
      <rect class="a" x={146} y={42} width={32} height={14} rx={4} />
      <Bar k="oa" x={153} y={47} w={18} />
      <Bar x={60} y={76} w={72} />
      <Bar x={60} y={85} w={44} />
      <path class="l" d="M54 96h130" />
      <Bar x={60} y={104} w={58} />
      <Bar x={60} y={113} w={36} />
    </Sketch>
  );
}

function PersonAnswers() {
  return (
    <Sketch w={200} h={132}>
      <Panel x={44} y={6} w={112} h={120}>
        <circle class="a" cx={58} cy={48.5} r={4.5} />
        <Bubble k="g" x={67} y={41} w={68} />
        <Bubble x={98} y={63} w={50} />
        <circle class="a" cx={58} cy={92.5} r={4.5} />
        <Bubble k="g" x={67} y={85} w={52} />
        <Composer x={52} y={106} w={96} />
      </Panel>
    </Sketch>
  );
}

/** How a conversation gets from the assistant to a person. */
export function HandoffSteps() {
  const s = t.value.schema.handoff;
  const scenes = [<AsksForPerson key="a" />, <Queue key="b" />, <PersonAnswers key="c" />];
  return (
    <figure class="scenes">
      <figcaption>{s.title}</figcaption>
      <ol>
        {s.steps.map(([title, body], i) => (
          <li key={title}>
            {scenes[i]}
            <strong>{title}</strong>
            <p>{body}</p>
          </li>
        ))}
      </ol>
    </figure>
  );
}

// ---------------------------------------------------------------- leads

/** The field below an answer about prices, with the text this website shows there and a question somebody asked. */
export function LeadField({
  question,
  prompt,
  rate,
}: {
  question: string;
  prompt: string;
  /** Of the last 30 days: who asked such a question, and who left contact details. */
  rate?: { asked: number; left: number; text: string } | null;
}) {
  const s = t.value.schema.lead;
  return (
    <figure class="lead-field">
      <figcaption>{s.title}</figcaption>
      <div class="mock" aria-hidden="true">
        <p class="mock-asked">{question}</p>
        <div class="mock-lines">
          <i />
          <i />
          <i />
        </div>
        <div class="mock-lead">
          <p>{prompt}</p>
          <div class="mock-field">
            <span>{s.field}</span>
            <b>{s.send}</b>
          </div>
        </div>
      </div>
      <p>{s.body}</p>
      {rate && rate.asked > 0 && (
        <p class="lead-rate">
          <span class="meter" aria-hidden="true">
            <i style={{ width: `${Math.min(100, (rate.left / rate.asked) * 100)}%` }} />
          </span>
          {rate.text}
        </p>
      )}
    </figure>
  );
}

// ---------------------------------------------------------------- channels

function Web() {
  return (
    <Sketch w={240} h={140}>
      <rect class="f" x={6} y={6} width={228} height={128} rx={8} />
      <path class="l" d="M6 26h228M156 26v108" />
      <circle class="g" cx={18} cy={16} r={3} />
      <circle class="g" cx={28} cy={16} r={3} />
      <circle class="g" cx={38} cy={16} r={3} />
      <rect class="g" x={56} y={11} width={110} height={10} rx={5} />
      <rect class="td" x={18} y={38} width={62} height={6} rx={3} />
      <Bar x={18} y={54} w={120} />
      <Bar x={18} y={63} w={104} />
      <rect class="m" x={16} y={70} width={114} height={10} rx={2} />
      <Bar k="om" x={18} y={73} w={110} />
      <Bar x={18} y={86} w={116} />
      <Bar x={18} y={95} w={78} />
      <rect class="g" x={18} y={108} width={120} height={16} rx={3} />
      <circle class="a" cx={168} cy={38} r={4} />
      <Bar k="td" x={177} y={36} w={30} />
      <Bubble x={184} y={50} w={42} />
      <Bar x={164} y={74} w={58} />
      <Bar x={164} y={83} w={44} />
      <rect class="g" x={164} y={93} width={40} height={12} rx={3} />
      <rect class="a" x={167} y={96} width={6} height={6} rx={1.5} />
      <Bar x={177} y={97} w={22} />
      <path class="tie" d="M163 99c-14 0-12-24-30-24" />
      <path class="tie-end" d="M137 72l-5 3 5 3" />
      <Composer x={164} y={114} w={62} />
    </Sketch>
  );
}

const QR = [
  [5, 0],
  [7, 0],
  [6, 1],
  [5, 2],
  [8, 2],
  [0, 5],
  [2, 5],
  [3, 5],
  [5, 5],
  [7, 5],
  [9, 5],
  [11, 5],
  [1, 6],
  [4, 6],
  [6, 6],
  [8, 6],
  [10, 6],
  [0, 7],
  [3, 7],
  [5, 7],
  [9, 7],
  [12, 7],
  [5, 9],
  [7, 9],
  [9, 9],
  [11, 9],
  [6, 10],
  [8, 10],
  [12, 10],
  [5, 11],
  [9, 11],
  [10, 11],
  [6, 12],
  [8, 12],
  [11, 12],
];

function Finder({ x, y }: { x: number; y: number }) {
  return (
    <>
      <rect class="q" x={x} y={y} width={16} height={16} rx={2} />
      <rect class="qo" x={x + 3} y={y + 3} width={10} height={10} rx={1} />
      <rect class="q" x={x + 5.5} y={y + 5.5} width={5} height={5} rx={0.5} />
    </>
  );
}

function Phone({ x, children }: { x: number; children: ComponentChildren }) {
  return (
    <>
      <rect class="f" x={x} y={6} width={72} height={128} rx={12} />
      {children}
    </>
  );
}

function Link() {
  return (
    <Sketch w={240} h={140}>
      <Phone x={36}>
        <circle class="a" cx={50} cy={24} r={4.5} />
        <Bar k="td" x={60} y={22} w={30} />
        <path class="l" d="M36 36h72" />
        <Bubble x={62} y={46} w={38} />
        <Bar x={46} y={70} w={50} />
        <Bar x={46} y={79} w={38} />
        <Bar x={46} y={88} w={46} />
        <Composer x={44} y={112} w={56} />
      </Phone>
      <path class="tie" d="M132 70h-14" />
      <path class="tie-end" d="M123 67l-5 3 5 3" />
      <rect class="f" x={136} y={32} width={76} height={76} rx={6} />
      <Finder x={144} y={40} />
      <Finder x={188} y={40} />
      <Finder x={144} y={84} />
      {QR.map(([cx, cy]) => (
        <rect key={`${cx}-${cy}`} class="q" x={144 + cx! * 4.6} y={40 + cy! * 4.6} width={3.6} height={3.6} />
      ))}
    </Sketch>
  );
}

function App() {
  return (
    <Sketch w={240} h={140}>
      <Phone x={84}>
        <path class="i" d="M94 18l7 7m0-7l-7 7" />
        <Bar k="td" x={110} y={19.5} w={28} />
        <path class="l" d="M84 34h72M84 114h72" />
        <Bubble x={108} y={42} w={40} />
        <Bar x={94} y={66} w={50} />
        <Bar x={94} y={75} w={36} />
        <Composer x={92} y={92} w={56} />
        <circle class="g" cx={99} cy={124} r={3.5} />
        <circle class="g" cx={113} cy={124} r={3.5} />
        <circle class="a" cx={127} cy={124} r={3.5} />
        <circle class="g" cx={141} cy={124} r={3.5} />
      </Phone>
      <circle class="m" cx={133} cy={118} r={4} />
    </Sketch>
  );
}

function Wechat() {
  return (
    <Sketch w={240} h={140}>
      <Phone x={84}>
        <Bar k="td" x={94} y={19} w={20} />
        <rect class="f" x={120} y={14} width={28} height={13} rx={6.5} />
        <circle class="td" cx={126} cy={20.5} r={1.1} />
        <circle class="td" cx={129.6} cy={20.5} r={1.1} />
        <circle class="td" cx={133.2} cy={20.5} r={1.1} />
        <circle class="i" cx={141.5} cy={20.5} r={2.6} />
        <path class="l" d="M84 34h72" />
        <rect class="g" x={92} y={42} width={56} height={20} rx={4} />
        <Bar x={92} y={68} w={36} />
        <rect class="fa" x={92} y={78} width={56} height={48} rx={6} />
        <Bubble x={112} y={84} w={30} />
        <Bar x={98} y={105} w={40} />
        <Bar x={98} y={113} w={28} />
      </Phone>
    </Sketch>
  );
}

function Users() {
  return (
    <Sketch w={240} h={140}>
      <rect class="f" x={22} y={22} width={106} height={70} rx={6} />
      <path class="l" d="M10 100h130" />
      <circle class="a" cx={38} cy={38} r={5} />
      <Bar k="td" x={48} y={36} w={34} />
      <Bubble x={72} y={52} w={46} />
      <Bar x={32} y={76} w={52} />
      <rect class="f" x={164} y={12} width={60} height={112} rx={10} />
      <circle class="a" cx={178} cy={28} r={5} />
      <Bar k="td" x={188} y={26} w={24} />
      <Bubble x={180} y={44} w={36} />
      <Bar x={172} y={66} w={40} />
      <Bar x={172} y={75} w={28} />
      <Composer x={172} y={102} w={44} />
      <path class="tie" d="M128 58h36" />
      <circle class="fa" cx={146} cy={58} r={9} />
      <path class="ia" d="M142.4 58.2l2.6 2.6 4.8-5.2" />
    </Sketch>
  );
}

const PICTURES = { web: Web, page: Link, app: App, wechat: Wechat, users: Users };

/** What a channel looks like once it is installed. */
export function ChannelPicture({ place }: { place: keyof typeof PICTURES | 'server' }) {
  const s = t.value.schema.channels;
  if (place === 'server') {
    return (
      <figure class="picture is-wide">
        <ol class="arch" aria-label={s.server}>
          {s.parts.map(([name, what]) => (
            <li key={name}>
              <strong>{name}</strong>
              <span>{what}</span>
            </li>
          ))}
        </ol>
        <figcaption>{s.server}</figcaption>
      </figure>
    );
  }
  const Picture = PICTURES[place];
  return (
    <figure class="picture">
      <Picture />
      <figcaption>
        <strong>{s.installed}</strong>
        {s[place]}
      </figcaption>
    </figure>
  );
}
