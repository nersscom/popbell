import { batch } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import type { AdminSite, CrawlJob } from '../../shared/api.ts';
import { describeError, t } from '../i18n/index.ts';
import { isLocalhost, readAddress, snippetFor } from '../lib/address.ts';
import { api, RequestError } from '../lib/api.ts';
import { hostOf } from '../lib/format.ts';
import { useAction, useLoad } from '../lib/hooks.ts';
import { navigate, sitePath } from '../lib/router.ts';
import { signOut } from '../lib/session.ts';
import { lang, me, putSite, setLang, setMe, sites } from '../lib/store.ts';
import { browserZone } from '../lib/time-zones.ts';
import { Button, ErrorNotice, LinkButton, Notice, Snippet } from '../ui/basics.tsx';
import { CrawlStatus, useCrawl } from '../ui/Crawl.tsx';
import { TextField } from '../ui/fields.tsx';
import { Icon, Mark } from '../ui/Icon.tsx';
import { LoginForm } from '../ui/overlays.tsx';
import { TryPanel } from './TryPanel.tsx';

export const MIN_PASSWORD = 10;

/** What a website is called until somebody chooses a name. */
const nameOf = (url: string) => hostOf(url).replace(/^www\./, '');

function StartPage({
  step,
  title,
  intro,
  wide,
  children,
}: {
  step?: number;
  title: string;
  intro?: string;
  wide?: boolean;
  children: ComponentChildren;
}) {
  const s = t.value.setup;
  return (
    <div class={wide ? 'start start-wide' : 'start'}>
      {!wide && <Board />}
      <header class="start-head">
        <Mark />
        <strong>Popbell</strong>
        <button type="button" class="link" onClick={() => setLang(lang.value === 'zh' ? 'en' : 'zh')}>
          {lang.value === 'zh' ? 'English' : '中文'}
        </button>
      </header>
      <main>
        {step && (
          <ol class="steps" aria-label={s.step(step)}>
            {s.steps.map((name, i) => (
              <li
                key={name}
                class={i + 1 < step ? 'is-done' : undefined}
                aria-current={i + 1 === step ? 'step' : undefined}
              >
                <span>{i + 1 < step ? <Icon name="check" size={13} /> : i + 1}</span>
                {name}
              </li>
            ))}
          </ol>
        )}
        <h1>{title}</h1>
        {intro && <p class="start-intro">{intro}</p>}
        {children}
      </main>
    </div>
  );
}

/** What the product does, in one picture: a question, its answer, and the sentence the answer rests on. */
function Board() {
  const b = t.value.shell.board;
  const [before, quote, after] = b.text;
  return (
    <aside class="board" aria-hidden="true">
      <p class="board-ask">
        <span>{b.question}</span>
      </p>
      <p class="board-answer">{b.answer}</p>
      <div class="board-page">
        <h2>{b.heading}</h2>
        <p>
          {before}
          <mark>{quote}</mark>
          {after}
        </p>
      </div>
      <p class="board-line">{b.line}</p>
    </aside>
  );
}

export function SignIn() {
  const trial = me.value?.trial;
  const s = t.value.shell.trial;
  return (
    <StartPage
      title={trial ? s.title : t.value.login.title}
      intro={trial && s.intro(trial.login, trial.password)}
    >
      <LoginForm needsLogin={me.value?.needsLogin ?? false} onDone={setMe} />
      {trial && (
        <p class="start-wayfinding">
          <a href={lang.value === 'zh' ? '/demo/zh/' : '/demo/'}>{s.demoLink}</a>
          {' · '}
          <a href={lang.value === 'zh' ? '/zh.html' : '/'}>{s.siteLink}</a>
        </p>
      )}
    </StartPage>
  );
}

/** Where an invitation leads: the invited person chooses a password and is signed in. */
export function Join({ code }: { code: string }) {
  const invited = useLoad(() => api.invitation(code), [code]);
  const [password, setPassword] = useState('');
  const { busy, error, run } = useAction();
  const w = t.value.team;
  const s = t.value.setup;
  // Leaves no code behind in the address or in the history.
  const leave = () => navigate('#/', 'replace');
  const gone = [invited.error, error].some((e) => e instanceof RequestError && e.code === 'not_found');
  if (gone) {
    return (
      <StartPage title={w.joinGone} intro={w.joinGoneBody}>
        <Button tone="primary" onClick={leave}>
          {w.toLogin}
        </Button>
      </StartPage>
    );
  }
  const user = invited.data;
  if (!user) {
    return (
      <div class="gate">
        {invited.error ? <ErrorNotice error={invited.error} retry={invited.reload} /> : null}
      </div>
    );
  }
  const here = me.value?.user;
  const short = password.length > 0 && password.length < MIN_PASSWORD;
  return (
    <StartPage title={w.joinTitle(user.name || user.login)} intro={w.joinBody}>
      <p class="join-role">
        <strong>{w.roles[user.role]}</strong>
        <span>{w.roleNotes[user.role]}</span>
      </p>
      {here && <Notice tone="warn">{w.joinSwitch(here.name || here.login)}</Notice>}
      <form
        class="stack"
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            const now = await api.join(code, password);
            batch(() => {
              sites.value = [];
              setMe(now);
              leave();
            });
          });
        }}
      >
        {/* Password managers save the name with the password. */}
        <input
          class="sr"
          type="text"
          autoComplete="username"
          value={user.login}
          readOnly
          tabIndex={-1}
          aria-hidden="true"
        />
        <TextField
          label={s.password}
          type="password"
          autoComplete="new-password"
          autoFocus
          value={password}
          onInput={setPassword}
          hint={short ? s.passwordShort : s.passwordHint}
        />
        <p class="hint">{w.joinAs(user.login)}</p>
        <ErrorNotice error={error} />
        <div class="row">
          <Button type="submit" tone="primary" busy={busy} disabled={password.length < MIN_PASSWORD}>
            {w.joinRun}
          </Button>
        </div>
      </form>
    </StartPage>
  );
}

/** For people who cannot add a website themselves. */
export function NoSite({ onCheck }: { onCheck: () => void }) {
  const w = t.value.team;
  return (
    <StartPage title={w.noSite} intro={w.noSiteBody}>
      <div class="row">
        <Button tone="primary" onClick={onCheck}>
          {w.checkAgain}
        </Button>
        <Button tone="ghost" onClick={signOut}>
          {t.value.account.logout}
        </Button>
      </div>
    </StartPage>
  );
}

/** `given`: the token from the link in the server log. It is asked for only without it, or when it is out of date. */
export function SetPassword({ given = '' }: { given?: string }) {
  const [token, setToken] = useState(given);
  const [password, setPassword] = useState('');
  const { busy, error, run } = useAction();
  const s = t.value.setup;
  const wrongToken = error instanceof RequestError && error.code === 'unauthorized';
  const [askToken, setAskToken] = useState(!given);
  if (wrongToken && !askToken) setAskToken(true);
  const short = password.length > 0 && password.length < MIN_PASSWORD;
  return (
    <StartPage step={1} title={s.passwordTitle} intro={s.passwordBody}>
      <form
        class="stack"
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            const now = await api.setup(token.trim(), password);
            batch(() => {
              setMe(now);
              // Leaves no token behind in the address or in the history.
              navigate('#/', 'replace');
            });
          });
        }}
      >
        {askToken && (
          <TextField
            label={s.token}
            hint={s.tokenHint}
            error={wrongToken ? s.tokenWrong : null}
            value={token}
            onInput={setToken}
            autoComplete="off"
            autoFocus
          />
        )}
        <TextField
          label={s.password}
          type="password"
          autoComplete="new-password"
          autoFocus={!askToken}
          value={password}
          onInput={setPassword}
          hint={short ? s.passwordShort : s.passwordHint}
        />
        <ErrorNotice error={wrongToken ? null : error} />
        <div class="row">
          <Button
            type="submit"
            tone="primary"
            busy={busy}
            disabled={!token.trim() || password.length < MIN_PASSWORD}
          >
            {s.passwordNext}
          </Button>
        </div>
      </form>
    </StartPage>
  );
}

export function AddSite({ first }: { first?: boolean }) {
  const [address, setAddress] = useState('');
  const [invalid, setInvalid] = useState(false);
  const { busy, error, run } = useAction();
  const s = t.value.setup;
  return (
    <StartPage step={first ? 2 : undefined} title={s.siteTitle} intro={s.siteBody}>
      <form
        class="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const baseUrl = readAddress(address);
          setInvalid(!baseUrl);
          if (!baseUrl) return;
          run(async () => {
            const site = await api.createSite({
              name: nameOf(baseUrl),
              baseUrl,
              settings: { behavior: { timeZone: browserZone() } },
            });
            // The website exists even if reading it cannot start; the next page shows what went wrong.
            await api.crawl(site.id).catch(() => {});
            batch(() => {
              putSite(site);
              navigate(sitePath(site.id, 'setup'));
            });
          });
        }}
      >
        <TextField
          label={s.address}
          type="text"
          placeholder="example.com"
          autoComplete="url"
          autoFocus
          value={address}
          onInput={(value) => {
            setAddress(value);
            setInvalid(false);
          }}
          error={invalid ? s.addressInvalid : error ? describeError(error) : null}
        />
        <div class="row">
          <Button type="submit" tone="primary" busy={busy} disabled={!address.trim()}>
            {s.siteNext}
          </Button>
          {!first && (
            <Button tone="ghost" onClick={() => history.back()}>
              {t.value.common.cancel}
            </Button>
          )}
        </div>
      </form>
    </StartPage>
  );
}

export function Install({ site }: { site: AdminSite }) {
  const crawl = useCrawl(site.id);
  const llm = useLoad(api.llm, []);
  const s = t.value.setup;
  const publicUrl = me.value?.publicUrl || location.origin;
  const hasModel = llm.data && llm.data.provider !== 'none';
  // Mostly a slip in the address, which is best corrected right here.
  const nothingRead =
    site.stats.documents === 0 && crawl.data?.status === 'failed' && crawl.data.indexed === 0;
  return (
    <StartPage step={3} title={s.installTitle} intro={s.installBody} wide>
      <Snippet code={snippetFor(publicUrl, site.id)} />
      {isLocalhost(publicUrl) && <p class="hint">{t.value.settings.publicUrlMissing}</p>}
      <div class="start-columns">
        <div class="stack">
          {crawl.data && <CrawlStatus job={crawl.data} />}
          {nothingRead && <OtherAddress site={site} onStarted={crawl.set} />}
          <ErrorNotice error={crawl.error} retry={crawl.reload} />
          {llm.data &&
            (hasModel ? (
              <p class="start-model">
                <Icon name="check" size={16} />
                {s.modelReady(llm.data.model)}
              </p>
            ) : (
              <section class="start-model-offer">
                <h2>{s.modelTitle}</h2>
                <p>{s.modelBody}</p>
                <div class="row">
                  <LinkButton href="#/model" icon="model">
                    {s.modelAction}
                  </LinkButton>
                  <span class="muted">{s.modelLater}</span>
                </div>
              </section>
            ))}
        </div>
        <section class="start-try">
          <h2>{s.tryTitle}</h2>
          <p>{s.tryBody}</p>
          <TryPanel key={site.baseUrl} site={site} ready={site.stats.documents > 0} />
        </section>
      </div>
      <div class="start-end">
        <LinkButton href={sitePath(site.id, 'overview')} tone="primary">
          {s.finish}
        </LinkButton>
      </div>
    </StartPage>
  );
}

/** After a first read that brought nothing: corrects the address and reads again. */
function OtherAddress({ site, onStarted }: { site: AdminSite; onStarted: (job: CrawlJob) => void }) {
  const [address, setAddress] = useState(site.baseUrl);
  const { busy, error, run } = useAction();
  const s = t.value.setup;
  const baseUrl = readAddress(address);
  return (
    <form
      class="stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (!baseUrl) return;
        run(async () => {
          if (baseUrl !== site.baseUrl) {
            // The name came from the address, unless somebody has chosen another one since.
            const name = site.name === nameOf(site.baseUrl) ? nameOf(baseUrl) : site.name;
            putSite(await api.updateSite(site.id, { name, baseUrl }));
          }
          onStarted(await api.crawl(site.id));
        });
      }}
    >
      <TextField
        label={s.address}
        autoComplete="url"
        value={address}
        onInput={setAddress}
        error={address.trim() && !baseUrl ? s.addressInvalid : error ? describeError(error) : null}
      />
      <div class="row">
        <Button type="submit" busy={busy} disabled={!baseUrl}>
          {s.siteNext}
        </Button>
      </div>
    </form>
  );
}
