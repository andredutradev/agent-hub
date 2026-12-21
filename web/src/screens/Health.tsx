import { ArrowRight, HeartPulse, RotateCcw, Wrench } from 'lucide-react';
import { useEffect } from 'react';
import { get } from '../api';
import { usePreview } from '../components/PreviewDialog';
import { EmptyState, ErrorState, ScreenHeader, SeverityDots, plural } from '../components/ui';
import { useNavigate, type ScreenId } from '../nav';
import { tildePath } from '../preview';
import { SEVERITY, type SeverityCount } from '../status';
import type { HealthIssue, Inventory } from '../types';
import { useApi } from '../useApi';
import { groupBySeverity, healthTarget, type HealthTarget } from './maint-data';
import { saveSelectedSkill } from './SkillDetail';

type Data = { inv: Inventory; issues: HealthIssue[] };
const load = async (): Promise<Data> => {
  const [inv, issues] = await Promise.all([get<Inventory>('/api/inventory'), get<HealthIssue[]>('/api/health')]);
  return { inv, issues };
};

const SCREEN_LABEL: Record<'instructions' | 'plugins', string> = {
  instructions: 'Abrir Instruções',
  plugins: 'Abrir Plugins',
};

/** What is wrong with the agents' folders, worst first, each with the fix or the place to fix it. */
export function Health() {
  const res = useApi(load);
  const preview = usePreview();
  const go = useNavigate();
  useEffect(() => {
    if (res.data) preview.setMeta(res.data.inv);
  }, [res.data, preview]);

  const actions = (
    <button type="button" className="btn btn-ghost" onClick={res.reload} disabled={res.loading || res.reloading}>
      <RotateCcw size={13} className={res.reloading ? 'animate-spin [animation-direction:reverse]' : ''} aria-hidden />
      Verificar de novo
    </button>
  );

  if (res.error && !res.data) {
    return (
      <>
        <ScreenHeader title="Saúde" actions={actions} />
        <ErrorState error={res.error} onRetry={res.reload} />
      </>
    );
  }
  if (!res.data) {
    return (
      <div aria-busy="true" aria-label="Verificando a saúde">
        <ScreenHeader title="Saúde" subtitle={<span className="skeleton inline-block h-3.5 w-56 align-middle" />} />
        <div className="skeleton h-64 w-full" />
      </div>
    );
  }

  const { inv, issues } = res.data;
  const groups = groupBySeverity(issues);
  const counts: SeverityCount = { error: 0, warn: 0, info: 0 };
  for (const i of issues) counts[i.severity]++;

  const act = (issue: HealthIssue, t: HealthTarget) => {
    if (!t) return;
    if (t.kind === 'fix') preview.open({ requests: [{ op: 'fix', issueId: issue.id }] }, { onDone: res.reload });
    else if (t.kind === 'skill') {
      saveSelectedSkill(t.name);
      go('skills');
    } else go(t.screen as ScreenId);
  };

  return (
    <>
      <ScreenHeader
        title="Saúde"
        subtitle={
          issues.length === 0 ? (
            'Nenhum problema encontrado'
          ) : (
            <span className="inline-flex items-center gap-2.5">
              {plural(issues.length, 'achado', 'achados')}
              <span className="inline-flex items-center gap-2 text-xs">
                <SeverityDots alerts={counts} />
              </span>
            </span>
          )
        }
        actions={actions}
      />
      {res.error && (
        <div className="mb-4">
          <ErrorState error={res.error} onRetry={res.reload} />
        </div>
      )}
      {groups.length === 0 ? (
        <section className="panel">
          <EmptyState icon={HeartPulse} title="Tudo em ordem">
            Nenhum link quebrado, skill com problema, cópia esquecida ou segredo exposto nas pastas dos agentes.
          </EmptyState>
        </section>
      ) : (
        <div className="flex flex-col gap-4">
          {groups.map((g) => {
            const sev = SEVERITY[g.severity];
            const hid = `health-${g.severity}`;
            return (
              <section key={g.severity} className="panel" aria-labelledby={hid}>
                <h2 id={hid} className="flex h-11 items-center gap-2 border-b border-line px-4 text-sm font-semibold text-fg">
                  <sev.icon size={15} className={sev.tone} aria-hidden />
                  <span className="first-letter:uppercase">{g.issues.length === 1 ? sev.one : sev.many}</span>
                  <span className="num font-normal text-fg-3">{g.issues.length}</span>
                </h2>
                <ul className="flex flex-col">
                  {g.issues.map((issue) => (
                    <IssueRow key={issue.id} issue={issue} home={inv.home} target={healthTarget(issue, inv)} onAct={act} />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}

function IssueRow({
  issue,
  home,
  target,
  onAct,
}: {
  issue: HealthIssue;
  home: string;
  target: HealthTarget;
  onAct: (issue: HealthIssue, t: HealthTarget) => void;
}) {
  const label = !target ? null : target.kind === 'fix' ? 'Corrigir' : target.kind === 'skill' ? 'Abrir skill' : SCREEN_LABEL[target.screen];
  return (
    <li className="flex flex-col gap-2 border-line px-4 py-3 not-first:border-t sm:flex-row sm:items-start sm:gap-4">
      <div className="min-w-0 flex-1">
        <p className="font-medium text-fg">{issue.title}</p>
        {issue.detail && <p className="mt-0.5 max-w-[75ch] text-sm text-fg-2 [overflow-wrap:anywhere]">{issue.detail}</p>}
        {issue.paths.length > 0 && (
          <ul className="mt-1.5 flex flex-col gap-0.5">
            {issue.paths.map((p) => (
              <li key={p} className="truncate font-mono text-xs text-fg-3" title={p}>
                {tildePath(p, home)}
              </li>
            ))}
          </ul>
        )}
      </div>
      {label && target && (
        <button
          type="button"
          className={`btn shrink-0 self-start ${target.kind === 'fix' ? 'btn-outline' : 'btn-ghost'}`}
          title={target.kind === 'fix' ? 'Mostra o que vai mudar antes de corrigir (abre a prévia)' : undefined}
          onClick={() => onAct(issue, target)}
        >
          {target.kind === 'fix' ? <Wrench size={13} aria-hidden /> : <ArrowRight size={13} aria-hidden />}
          {label}
        </button>
      )}
    </li>
  );
}
