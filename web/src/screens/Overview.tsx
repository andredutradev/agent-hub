import {
  ArrowRight,
  CircleCheck,
  CircleX,
  History,
  Info,
  LoaderCircle,
  Lock,
  RotateCcw,
  SearchX,
  TriangleAlert,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import { agentIdentity } from '../agents';
import { get } from '../api';
import { AgentIcon } from '../components/AgentIcon';
import { StateBadge } from '../components/StateBadge';
import { EmptyState, ErrorState, ScreenHeader, fullDate, plural, relativeTime } from '../components/ui';
import { useNavigate } from '../nav';
import { STATE_ORDER } from '../states';
import type { HealthIssue, Inventory, JournalStatus, JournalSummary } from '../types';
import { useApi } from '../useApi';
import { summarizeAgents, type AgentSummary, type InstructionsStatus, type SeverityCount } from './overview-data';

type OverviewData = { inv: Inventory; issues: HealthIssue[]; journal: JournalSummary[] };

const loadOverview = async (): Promise<OverviewData> => {
  const [inv, issues, journal] = await Promise.all([
    get<Inventory>('/api/inventory'),
    get<HealthIssue[]>('/api/health'),
    get<JournalSummary[]>('/api/journal'),
  ]);
  // newest first by start time (ids created in the same second do not sort by time)
  journal.sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0));
  return { inv, issues, journal };
};

const timeFmt = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function Overview() {
  const res = useApi(loadOverview);
  const { data, error, loading, reloading, updatedAt, reload } = res;

  const actions = (
    <>
      {updatedAt && (
        <span className="num text-xs text-fg-3" aria-live="polite">
          Atualizado às {timeFmt.format(updatedAt)}
        </span>
      )}
      <button type="button" className="btn btn-ghost" onClick={reload} disabled={reloading || loading}>
        <RotateCcw size={13} className={reloading ? 'animate-spin [animation-direction:reverse]' : ''} aria-hidden />
        Atualizar
      </button>
    </>
  );

  if (error && !data) {
    return (
      <>
        <ScreenHeader title="Visão geral" actions={actions} />
        <ErrorState error={error} onRetry={reload} />
      </>
    );
  }
  if (loading || !data) return <OverviewSkeleton actions={actions} />;

  const { inv, issues, journal } = data;
  const { agents } = summarizeAgents(inv, issues);
  const shared = inv.skills.filter((s) => s.copies.some((c) => c.root.owner === 'shared')).length;
  const problems = issues.filter((i) => i.severity !== 'info').length;

  return (
    <>
      <ScreenHeader
        title="Visão geral"
        subtitle={
          <>
            {plural(inv.skills.length, 'skill', 'skills')} em {plural(inv.agents.length, 'agente', 'agentes')}
            <Sep />
            {plural(shared, 'compartilhada', 'compartilhadas')}
            <Sep />
            {problems === 0 ? 'nenhum alerta' : plural(problems, 'alerta', 'alertas')}
          </>
        }
        actions={actions}
      />
      {error && (
        <div className="mb-4">
          <ErrorState error={error} onRetry={reload} />
        </div>
      )}

      <section aria-label="Agentes" className="grid gap-3 xl:grid-cols-2">
        {agents.map((s) => (
          <AgentCard key={s.agent.id} s={s} />
        ))}
      </section>

      <div className="mt-3 grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <Timeline journal={journal.slice(0, 10)} total={journal.length} />
        <HealthSummary issues={issues} />
      </div>
    </>
  );
}

const Sep = () => (
  <span className="mx-1.5 text-fg-3" aria-hidden>
    ·
  </span>
);

// ---------- agent card ----------

const INSTRUCTIONS: Record<InstructionsStatus, { label: string; tone: string }> = {
  shared: { label: 'Compartilhadas', tone: 'text-fg' },
  own: { label: 'Arquivo próprio', tone: 'text-warn' },
  missing: { label: 'Ausentes', tone: 'text-fg-3' },
  none: { label: 'Não se aplica', tone: 'text-fg-3' },
};

function AgentCard({ s }: { s: AgentSummary }) {
  const { agent } = s;
  const color = agentIdentity(agent.id, agent.color).color;
  const shown = STATE_ORDER.filter((st) => st !== 'off' && s.byState[st] > 0);
  const barTotal = shown.reduce((n, st) => n + s.byState[st], 0);
  const alertTotal = s.alerts.error + s.alerts.warn + s.alerts.info;
  const go = useNavigate();

  return (
    <article className="panel agent-wash flex flex-col" style={{ '--agent': color } as CSSProperties} aria-labelledby={`agent-${agent.id}`}>
      <header className="flex items-start gap-3 px-4 pt-4">
        <AgentIcon id={agent.id} color={agent.color} size="lg" />
        <div className="min-w-0 flex-1">
          <h2 id={`agent-${agent.id}`} className="truncate text-base font-semibold tracking-[-0.01em] text-fg">
            {agent.name}
          </h2>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-fg-3">
            {agent.writable ? <span>Edição liberada</span> : <Tag icon={Lock}>somente leitura</Tag>}
            {!agent.present && <Tag icon={SearchX}>não encontrado neste Mac</Tag>}
          </div>
        </div>
        <div className="text-right">
          <p className="num text-2xl leading-none font-semibold tracking-[-0.02em] text-fg">{s.visible}</p>
          <p className="mt-1 text-xs text-fg-3">{s.visible === 1 ? 'skill ativa' : 'skills ativas'}</p>
        </div>
      </header>

      <div className="px-4 pt-4">
        {barTotal > 0 ? (
          <div className="flex h-1.5 gap-0.5 overflow-hidden rounded-full" aria-hidden>
            {shown.map((st) => (
              <span key={st} className="state-dot h-full rounded-[1px]" style={{ flexGrow: s.byState[st], '--st': `var(--st-${st})` } as CSSProperties} />
            ))}
          </div>
        ) : (
          <div className="h-1.5 rounded-full bg-surface-2" aria-hidden />
        )}
        {shown.length > 0 ? (
          <ul className="mt-3 flex flex-wrap gap-1.5" aria-label={`Skills de ${agent.name} por estado`}>
            {shown.map((st) => (
              <li key={st}>
                <StateBadge state={st} count={s.byState[st]} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-xs text-fg-3">{agent.present ? 'Nenhuma skill encontrada nas pastas deste agente.' : 'As pastas deste agente não existem.'}</p>
        )}
      </div>

      <dl className="mt-4 grid grid-cols-3 border-t border-line text-xs">
        <Fact label="Plugins">
          {s.plugins.total === 0 ? (
            <span className="text-fg-3">Nenhum</span>
          ) : (
            <span className="num">
              <span className="text-fg">{s.plugins.active}</span>
              <span className="text-fg-3"> de {s.plugins.total} ativos</span>
            </span>
          )}
        </Fact>
        <Fact label="Instruções">
          <span className={INSTRUCTIONS[s.instructions].tone}>{INSTRUCTIONS[s.instructions].label}</span>
        </Fact>
        <Fact label="Alertas">
          {alertTotal === 0 ? (
            <span className="inline-flex items-center gap-1 text-fg-3">
              <CircleCheck size={12} className="text-ok" aria-hidden />
              Nenhum
            </span>
          ) : (
            <button type="button" onClick={() => go('health')} className="group inline-flex flex-wrap items-center gap-x-1.5 rounded-sm text-fg hover:underline">
              <SeverityDots alerts={s.alerts} />
              <span className="sr-only">ver na tela Saúde</span>
            </button>
          )}
        </Fact>
      </dl>
    </article>
  );
}

function Tag({ icon: Icon, children }: { icon: LucideIcon; children: string }) {
  return (
    <span className="inline-flex h-5 items-center gap-1 rounded-sm border border-line px-1.5 text-2xs font-medium text-fg-2">
      <Icon size={10} strokeWidth={2.4} aria-hidden />
      {children}
    </span>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 border-line px-3 py-3 not-first:border-l sm:px-4">
      <dt className="text-2xs font-medium text-fg-3">{label}</dt>
      <dd className="flex flex-wrap items-center gap-x-1.5 sm:block sm:truncate">{children}</dd>
    </div>
  );
}

const SEVERITY: Record<HealthIssue['severity'], { icon: LucideIcon; tone: string; one: string; many: string }> = {
  error: { icon: CircleX, tone: 'text-danger', one: 'erro', many: 'erros' },
  warn: { icon: TriangleAlert, tone: 'text-warn', one: 'aviso', many: 'avisos' },
  info: { icon: Info, tone: 'text-info', one: 'informação', many: 'informações' },
};

function SeverityDots({ alerts }: { alerts: SeverityCount }) {
  return (
    <>
      {(['error', 'warn', 'info'] as const)
        .filter((k) => alerts[k] > 0)
        .map((k) => {
          const { icon: Icon, tone, one, many } = SEVERITY[k];
          return (
            <span key={k} className="num inline-flex items-center gap-0.5" title={plural(alerts[k], one, many)}>
              <Icon size={12} className={tone} aria-hidden />
              {alerts[k]}
              <span className="sr-only"> {alerts[k] === 1 ? one : many}</span>
            </span>
          );
        })}
    </>
  );
}

// ---------- timeline ----------

const STATUS: Record<JournalStatus, { label: string; icon: LucideIcon; tone: string; spin?: boolean }> = {
  done: { label: 'Concluída', icon: CircleCheck, tone: 'text-ok' },
  'rolled-back': { label: 'Revertida', icon: Undo2, tone: 'text-warn' },
  failed: { label: 'Falhou', icon: CircleX, tone: 'text-danger' },
  running: { label: 'Em andamento', icon: LoaderCircle, tone: 'text-info', spin: true },
};

function Timeline({ journal, total }: { journal: JournalSummary[]; total: number }) {
  const go = useNavigate();
  return (
    <section className="panel flex flex-col" aria-labelledby="timeline-title">
      <PanelHeader id="timeline-title" title="Últimas operações">
        {total > 0 && (
          <button type="button" className="btn btn-ghost h-6 px-2 text-xs" onClick={() => go('history')}>
            Ver histórico
            <ArrowRight size={12} aria-hidden />
          </button>
        )}
      </PanelHeader>
      {journal.length === 0 ? (
        <EmptyState icon={History} title="Nenhuma operação ainda">
          Cada mudança feita pelo Agent Hub aparece aqui, com o que mudou no disco e a opção de desfazer.
        </EmptyState>
      ) : (
        <ol className="relative px-4 py-2">
          {journal.map((j, i) => {
            const st = STATUS[j.status];
            const last = i === journal.length - 1;
            return (
              <li key={j.id} className="relative flex gap-3 py-2">
                {!last && <span className="absolute top-8 bottom-[-0.5rem] left-[11px] w-px bg-line" aria-hidden />}
                <span className={`relative z-[1] mt-px inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-2 ${st.tone}`}>
                  <st.icon size={13} strokeWidth={2.2} className={st.spin ? 'animate-spin' : ''} aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-fg" title={j.title}>
                    {j.title}
                  </p>
                  <p className="mt-0.5 text-xs text-fg-3">
                    <span className={st.tone}>{st.label}</span>
                    <Sep />
                    {plural(j.steps, 'passo', 'passos')}
                    <Sep />
                    <time dateTime={j.startedAt} title={fullDate(j.startedAt)}>
                      {relativeTime(j.startedAt)}
                    </time>
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

// ---------- health ----------

function HealthSummary({ issues }: { issues: HealthIssue[] }) {
  const go = useNavigate();
  const count: SeverityCount = { error: 0, warn: 0, info: 0 };
  for (const i of issues) count[i.severity] += 1;
  const top = issues.slice(0, 5);
  return (
    <section className="panel flex flex-col" aria-labelledby="health-title">
      <PanelHeader id="health-title" title="Saúde">
        {issues.length > 0 && (
          <button type="button" className="btn btn-ghost h-6 px-2 text-xs" onClick={() => go('health')}>
            Abrir Saúde
            <ArrowRight size={12} aria-hidden />
          </button>
        )}
      </PanelHeader>
      {issues.length === 0 ? (
        <EmptyState icon={CircleCheck} title="Tudo em ordem">
          Nenhum link quebrado, duplicata ou segredo exposto nas pastas dos agentes.
        </EmptyState>
      ) : (
        <>
          <dl className="grid grid-cols-3 border-b border-line">
            {(['error', 'warn', 'info'] as const).map((k) => {
              const { icon: Icon, tone, many } = SEVERITY[k];
              return (
                <div key={k} className="flex flex-col gap-0.5 px-4 py-3 not-first:border-l not-first:border-line">
                  <dt className="inline-flex items-center gap-1 text-2xs font-medium text-fg-3 capitalize">
                    <Icon size={11} className={count[k] ? tone : ''} aria-hidden />
                    {many}
                  </dt>
                  <dd className={`num text-lg font-semibold ${count[k] ? 'text-fg' : 'text-fg-3'}`}>{count[k]}</dd>
                </div>
              );
            })}
          </dl>
          <ul className="flex flex-col py-1.5">
            {top.map((i) => {
              const { icon: Icon, tone } = SEVERITY[i.severity];
              return (
                <li key={i.id} className="flex items-start gap-2 px-4 py-1.5">
                  <Icon size={13} className={`mt-[3px] shrink-0 ${tone}`} aria-label={SEVERITY[i.severity].one} />
                  <span className="min-w-0 truncate text-fg-2" title={i.detail}>
                    {i.title}
                  </span>
                </li>
              );
            })}
            {issues.length > top.length && <li className="px-4 py-1.5 text-xs text-fg-3">e mais {issues.length - top.length}</li>}
          </ul>
        </>
      )}
    </section>
  );
}

function PanelHeader({ id, title, children }: { id: string; title: string; children?: ReactNode }) {
  return (
    <div className="flex h-11 items-center justify-between gap-2 border-b border-line pr-2 pl-4">
      <h2 id={id} className="text-sm font-semibold text-fg">
        {title}
      </h2>
      {children}
    </div>
  );
}

// ---------- loading ----------

function OverviewSkeleton({ actions }: { actions: ReactNode }) {
  return (
    <div aria-busy="true" aria-label="Carregando a visão geral">
      <ScreenHeader title="Visão geral" subtitle={<span className="skeleton inline-block h-3.5 w-64 align-middle" />} actions={actions} />
      <div className="grid gap-3 xl:grid-cols-2">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="panel p-4">
            <div className="flex items-center gap-3">
              <span className="skeleton size-9 rounded-lg" />
              <span className="skeleton h-4 w-32" />
            </div>
            <div className="skeleton mt-5 h-1.5 w-full rounded-full" />
            <div className="mt-3 flex gap-1.5">
              <span className="skeleton h-5.5 w-24" />
              <span className="skeleton h-5.5 w-20" />
              <span className="skeleton h-5.5 w-16" />
            </div>
            <div className="skeleton mt-5 h-9 w-full" />
          </div>
        ))}
      </div>
    </div>
  );
}
