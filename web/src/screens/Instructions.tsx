import { CircleDashed, FileWarning, Link2, ScrollText, Wrench } from 'lucide-react';
import { useDeferredValue, useEffect, type ReactNode } from 'react';
import { get } from '../api';
import { AgentIcon } from '../components/AgentIcon';
import { EditPane, useDraft } from '../components/EditPane';
import { Markdown } from '../components/lazy';
import { usePreview } from '../components/PreviewDialog';
import { EmptyState, ErrorState, PanelHeader, ScreenHeader, plural } from '../components/ui';
import { useLeaveGuard } from '../nav';
import { tildePath } from '../preview';
import type { HealthIssue, InstructionsView, Inventory } from '../types';
import { useApi } from '../useApi';
import { instructionRows, type InstructionRow } from './skill-data';

type Data = { inv: Inventory; issues: HealthIssue[] };
const loadMeta = async (): Promise<Data> => {
  const [inv, issues] = await Promise.all([get<Inventory>('/api/inventory'), get<HealthIssue[]>('/api/health')]);
  return { inv, issues };
};
const loadFile = () => get<InstructionsView>('/api/instructions');

/** The shared ~/.agents/AGENTS.md (editor and preview) and, per agent, whether its instructions file links to it. */
export function Instructions() {
  const meta = useApi(loadMeta);
  const file = useApi(loadFile);
  const preview = usePreview();
  useEffect(() => {
    if (meta.data) preview.setMeta(meta.data.inv);
  }, [meta.data, preview]);

  const error = meta.error ?? file.error;
  if (error && (!meta.data || !file.data)) {
    return (
      <>
        <ScreenHeader title="Instruções" />
        <ErrorState
          error={error}
          onRetry={() => {
            meta.reload();
            file.reload();
          }}
        />
      </>
    );
  }
  if (!meta.data || !file.data) {
    return (
      <div aria-busy="true" aria-label="Carregando as instruções">
        <ScreenHeader title="Instruções" subtitle={<span className="skeleton inline-block h-3.5 w-56 align-middle" />} />
        <div className="skeleton h-40 w-full" />
        <div className="skeleton mt-4 h-96 w-full" />
      </div>
    );
  }

  const { inv, issues } = meta.data;
  const rows = instructionRows(inv, issues);
  const linked = rows.filter((r) => r.status === 'link').length;
  const home = inv.home;
  const sharedPath = tildePath(file.data.info.path, home);

  return (
    <>
      <ScreenHeader
        title="Instruções"
        subtitle={
          <>
            <span className="font-mono text-xs">{sharedPath}</span>
            <span className="mx-1.5 text-fg-3" aria-hidden>
              ·
            </span>
            {linked === 0 ? 'nenhum agente carrega este arquivo' : `carregado por ${plural(linked, 'agente', 'agentes')}`}
          </>
        }
      />

      <section className="panel" aria-labelledby="instr-agents">
        <PanelHeader id="instr-agents" title="Arquivo de cada agente" />
        <ul className="flex flex-col">
          {rows.map((r) => (
            <AgentRow key={r.agent.id} row={r} home={home} />
          ))}
        </ul>
      </section>

      {file.data.content === null || file.data.hash === null ? (
        <section className="panel mt-4">
          <EmptyState icon={ScrollText} title="O arquivo compartilhado não existe">
            Crie {sharedPath} no seu editor; depois ele aparece aqui para editar, e os agentes podem apontar para ele.
          </EmptyState>
        </section>
      ) : (
        <SharedEditor view={file.data as InstructionsView & { content: string; hash: string }} sharedPath={sharedPath} />
      )}
    </>
  );
}

function SharedEditor({ view, sharedPath }: { view: { content: string; hash: string }; sharedPath: string }) {
  const d = useDraft(view);
  useLeaveGuard(d.dirty);
  const text = useDeferredValue(d.draft);
  return (
    <div className="mt-4 grid gap-4 lg:grid-cols-2">
      <section className="panel flex min-w-0 flex-col" aria-labelledby="instr-edit">
        <PanelHeader id="instr-edit" title="Editar" />
        <div className="flex min-h-[28rem] flex-1 flex-col p-3">
          <EditPane
            d={d}
            language="markdown"
            label={`Conteúdo de ${sharedPath}`}
            fetchDisk={async () => {
              const v = await loadFile();
              if (v.content === null || v.hash === null) throw new Error('o arquivo compartilhado não existe mais');
              return { content: v.content, hash: v.hash };
            }}
            request={(content, baseHash) => ({ op: 'editInstructions', content, baseHash })}
          />
        </div>
      </section>
      <section className="panel min-w-0" aria-labelledby="instr-preview">
        <PanelHeader id="instr-preview" title="Prévia">
          {d.dirty && <span className="text-2xs text-fg-3">mostra o texto ainda não salvo</span>}
        </PanelHeader>
        <div className="max-h-[44rem] overflow-y-auto px-5 py-4">
          <Markdown text={text} />
        </div>
      </section>
    </div>
  );
}

function AgentRow({ row, home }: { row: InstructionRow; home: string }) {
  const preview = usePreview();
  const { agent } = row;
  let status: ReactNode;
  switch (row.status) {
    case 'link':
      status = (
        <span className="instr-badge instr-ok">
          <Link2 size={12} aria-hidden />
          link para a compartilhada
        </span>
      );
      break;
    case 'file':
      status = (
        <span className="flex flex-wrap items-center gap-2">
          <span className="instr-badge instr-warn">
            <FileWarning size={12} aria-hidden />
            virou arquivo comum
          </span>
          <button
            type="button"
            className="btn btn-outline h-6 px-2 text-xs"
            aria-disabled={!row.issueId || !row.fixable}
            title={
              !row.issueId
                ? 'O alerta de saúde deste arquivo não foi encontrado; recarregue'
                : !row.fixable
                  ? 'Este caso não tem correção automática'
                  : 'Manda o arquivo para a Lixeira e põe um link para a compartilhada no lugar (abre a prévia)'
            }
            onClick={() => row.issueId && row.fixable && preview.open({ requests: [{ op: 'fix', issueId: row.issueId }] })}
          >
            <Wrench size={12} aria-hidden />
            Corrigir
          </button>
        </span>
      );
      break;
    case 'missing':
      status = (
        <span className="instr-badge instr-muted">
          <CircleDashed size={12} aria-hidden />
          arquivo não existe
        </span>
      );
      break;
    case 'none':
      status = <span className="text-xs text-fg-3">não se aplica</span>;
      break;
  }
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-line px-4 py-2.5 not-first:border-t">
      <span className="flex w-44 shrink-0 items-center gap-2">
        <AgentIcon id={agent.id} color={agent.color} size="sm" />
        <span className="font-medium text-fg">{agent.name}</span>
      </span>
      <span className="min-w-0 flex-1 truncate font-mono text-xs text-fg-2" title={row.path}>
        {row.path ? tildePath(row.path, home) : ''}
      </span>
      {status}
    </li>
  );
}
