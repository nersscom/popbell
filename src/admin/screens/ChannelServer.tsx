import { t } from '../i18n/index.ts';
import { checkDeployment, type Finding } from '../lib/deployment.ts';
import { useLoad } from '../lib/hooks.ts';
import { Button, CodeBlock, ErrorNotice } from '../ui/basics.tsx';
import { Icon } from '../ui/Icon.tsx';

export function ServerPlace() {
  const check = useLoad(checkDeployment, []);
  const d = t.value.deployment;
  const toFix = check.data?.filter(({ level }) => level !== 'ok') ?? [];
  const fine = check.data?.filter(({ level }) => level === 'ok') ?? [];
  return (
    <section class="step">
      <h2>{d.title}</h2>
      <p class="step-intro">{d.intro}</p>
      <ErrorNotice error={check.error} />
      <div class="findings" aria-live="polite" aria-busy={check.loading}>
        {toFix.map((finding) => (
          <ToFix key={finding.id} finding={finding} />
        ))}
        {check.data && !toFix.length && (
          <div class="verdict is-ok">
            <Icon name="check" size={18} />
            <strong>{d.allGood}</strong>
          </div>
        )}
        {fine.length > 0 && (
          <ul class="fine">
            {fine.map(({ id, values }) => (
              <li key={id}>
                <Icon name="check" size={16} />
                {d.findings[id](values).title}
              </li>
            ))}
          </ul>
        )}
      </div>
      {toFix.length > 0 && <p class="hint">{d.apply}</p>}
      <Button icon="refresh" busy={check.loading} onClick={check.reload}>
        {check.loading ? d.running : d.run}
      </Button>
    </section>
  );
}

function ToFix({ finding: { id, level, values } }: { finding: Finding }) {
  const { title, effect, fix, code } = t.value.deployment.findings[id](values);
  return (
    <div class={level === 'problem' ? 'verdict is-problem' : 'verdict'}>
      <Icon name="alert" size={18} />
      <div>
        <strong>{title}</strong>
        <p>{effect}</p>
        <p class="fix">{fix}</p>
        {code && <CodeBlock code={code} />}
      </div>
    </div>
  );
}
