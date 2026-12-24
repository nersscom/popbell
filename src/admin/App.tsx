import { useEffect } from 'preact/hooks';
import type { AdminSite } from '../shared/api.ts';
import { t } from './i18n/index.ts';
import { api } from './lib/api.ts';
import { extension, extensionFailed, loadExtension } from './lib/extension.ts';
import { useLoad } from './lib/hooks.ts';
import { connectLive } from './lib/live.ts';
import { navigate, route, type SitePage, sitePath } from './lib/router.ts';
import { can, currentSite, mayOpen, me, refreshSites, rememberSite, setMe, sites } from './lib/store.ts';
import { Shell } from './Shell.tsx';
import { Account } from './screens/Account.tsx';
import { Appearance } from './screens/Appearance.tsx';
import { Channels } from './screens/Channels.tsx';
import { Conversations } from './screens/Conversations.tsx';
import { Gaps } from './screens/Gaps.tsx';
import { Keys } from './screens/Keys.tsx';
import { Knowledge } from './screens/Knowledge.tsx';
import { Live } from './screens/Live.tsx';
import { Leads, Messages } from './screens/Messages.tsx';
import { Model } from './screens/Model.tsx';
import { Overview } from './screens/Overview.tsx';
import { Prep } from './screens/Prep.tsx';
import { Settings } from './screens/Settings.tsx';
import { AddSite, Install, Join, NoSite, SetPassword, SignIn } from './screens/Start.tsx';
import { Team } from './screens/Team.tsx';
import { ErrorNotice, Skeleton } from './ui/basics.tsx';
import { LoginHost, QuestionHost, ToastHost } from './ui/overlays.tsx';

export function App() {
  return (
    <>
      <Gate />
      <QuestionHost />
      <LoginHost />
      <ToastHost />
    </>
  );
}

function Gate() {
  const session = useLoad(async () => setMe(await api.me()), []);
  if (!me.value) {
    return (
      <div class="gate">
        {session.error ? <ErrorNotice error={session.error} retry={session.reload} /> : null}
      </div>
    );
  }
  if (route.value.page === 'join') return <Join key={route.value.code} code={route.value.code} />;
  if (me.value.state === 'setup') {
    const token = route.value.page === 'home' ? route.value.setupToken : undefined;
    return <SetPassword key={token} given={token} />;
  }
  if (me.value.state === 'login') return <SignIn />;
  return <Ready />;
}

/** Signed in. Without a website there is only one useful thing to do, so the console waits behind it. */
function Ready() {
  const loaded = useLoad(refreshSites, []);
  const site = currentSite.value;
  const r = route.value;
  const siteId = site?.id;
  useEffect(connectLive, []);
  useEffect(() => {
    loadExtension();
  }, [me.value?.extension?.name]);
  const allowed = mayOpen(r.page);

  useEffect(() => {
    if (siteId) rememberSite(siteId);
    // "#/", links to a deleted website and pages for other roles lead to the current website. Everyone has an overview.
    if (siteId && (r.page === 'home' || !allowed || ('siteId' in r && r.siteId !== siteId))) {
      navigate(sitePath(siteId, 'overview'), 'replace');
    }
  }, [siteId, r, allowed]);

  if (loaded.error && !sites.value.length) {
    return (
      <div class="gate">
        <ErrorNotice error={loaded.error} retry={loaded.reload} />
      </div>
    );
  }
  if (loaded.loading && !sites.value.length) return <div class="gate" />;
  if (!sites.value.length) return can('manage') ? <AddSite first /> : <NoSite onCheck={loaded.reload} />;
  if (!allowed) return <div class="gate" />;
  if (r.page === 'new-site') return <AddSite />;
  if (r.page === 'setup' && site?.id === r.siteId) return <Install key={site.id} site={site} />;
  return (
    <Shell>
      <Page />
    </Shell>
  );
}

function Page() {
  const r = route.value;
  if (r.page === 'model') return <Model />;
  if (r.page === 'team') return <Team />;
  if (r.page === 'keys') return <Keys />;
  if (r.page === 'account') return <Account />;
  if (r.page === 'extension') return <ExtensionPage key={r.name} name={r.name} />;
  if (!('siteId' in r)) return <Skeleton />;
  const site = sites.value.find((s) => s.id === r.siteId);
  if (!site) return <p>{t.value.errors.notFound}</p>;
  // Keyed by website: switching must not carry a half-edited form over to another one.
  return <PageOfSite key={site.id} page={r.page} site={site} rest={r.rest} />;
}

function ExtensionPage({ name }: { name: string }) {
  const place = extension.value.pages?.find((page) => page.name === name && can(page.duty));
  const missing =
    !place && (!me.value?.extension || extensionFailed.value || Object.keys(extension.value).length > 0);
  useEffect(() => {
    if (missing) navigate('#/', 'replace');
  }, [missing]);
  return place ? <place.view /> : <Skeleton />;
}

/** A key inside spread properties would be ignored, so it is given above. */
function PageOfSite({ page, ...props }: { page: SitePage; site: AdminSite; rest: string[] }) {
  switch (page) {
    case 'overview':
      return <Overview {...props} />;
    case 'live':
      return <Live {...props} />;
    case 'prep':
      return <Prep {...props} />;
    case 'knowledge':
      return <Knowledge {...props} />;
    case 'gaps':
      return <Gaps {...props} />;
    case 'conversations':
      return <Conversations {...props} />;
    case 'leads':
      return <Leads {...props} />;
    case 'messages':
      return <Messages {...props} />;
    case 'appearance':
      return <Appearance {...props} />;
    case 'channels':
      return <Channels {...props} />;
    case 'settings':
      return <Settings {...props} />;
    case 'setup':
      return null;
  }
}
