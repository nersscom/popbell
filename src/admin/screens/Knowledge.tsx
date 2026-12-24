import type { AdminSite } from '../../shared/api.ts';
import { t } from '../i18n/index.ts';
import { sitePath } from '../lib/router.ts';
import { PageHead, Tabs } from '../ui/basics.tsx';
import { DocumentEditor } from './DocumentEditor.tsx';
import { Documents } from './Documents.tsx';
import { Faqs } from './Faqs.tsx';

/** knowledge · knowledge/faq · knowledge/faq/<id> · knowledge/new · knowledge/doc/<id> */
export function Knowledge({ site, rest }: { site: AdminSite; rest: string[] }) {
  const [view, id] = rest;
  const k = t.value.knowledge;
  if (view === 'new') return <DocumentEditor key="new" site={site} />;
  if (view === 'doc' && id) return <DocumentEditor key={id} site={site} id={id} />;
  const faq = view === 'faq';
  return (
    <>
      <PageHead title={t.value.nav.knowledge} />
      <Tabs
        items={[
          {
            href: sitePath(site.id, 'knowledge'),
            label: k.documents,
            active: !faq,
            count: site.stats.documents,
          },
          { href: sitePath(site.id, 'knowledge', 'faq'), label: k.faqs, active: faq, count: site.stats.faqs },
        ]}
      />
      {faq ? <Faqs site={site} rest={rest} /> : <Documents site={site} />}
    </>
  );
}
