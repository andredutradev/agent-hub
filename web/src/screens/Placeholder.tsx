import { Hammer } from 'lucide-react';
import { EmptyState, ScreenHeader } from '../components/ui';

/** Screens not built yet (Skills, Instruções, Plugins, Saúde, Histórico, Lixeira arrive in the next steps). */
export function Placeholder({ title }: { title: string }) {
  return (
    <>
      <ScreenHeader title={title} />
      <div className="panel">
        <EmptyState icon={Hammer} title="Esta tela ainda está sendo montada">
          Por enquanto, a Visão geral mostra o resumo de cada agente e as últimas operações.
        </EmptyState>
      </div>
    </>
  );
}
