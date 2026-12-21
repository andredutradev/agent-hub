import { CircleCheck, CircleX, Info, LoaderCircle, TriangleAlert, Undo2, type LucideIcon } from 'lucide-react';
import type { HealthIssue, JournalStatus } from './types';

export type Severity = HealthIssue['severity'];
export type SeverityCount = Record<Severity, number>;

/** Health issue severity: icon, text tone and pt-BR names (singular / plural). */
export const SEVERITY: Record<Severity, { icon: LucideIcon; tone: string; one: string; many: string }> = {
  error: { icon: CircleX, tone: 'text-danger', one: 'erro', many: 'erros' },
  warn: { icon: TriangleAlert, tone: 'text-warn', one: 'aviso', many: 'avisos' },
  info: { icon: Info, tone: 'text-info', one: 'informação', many: 'informações' },
};
export const SEVERITY_ORDER: Severity[] = ['error', 'warn', 'info'];

/** Status of a journal entry (an operation). */
export const JOURNAL_STATUS: Record<JournalStatus, { label: string; icon: LucideIcon; tone: string; spin?: boolean }> = {
  done: { label: 'Concluída', icon: CircleCheck, tone: 'text-ok' },
  'rolled-back': { label: 'Revertida', icon: Undo2, tone: 'text-warn' },
  failed: { label: 'Falhou', icon: CircleX, tone: 'text-danger' },
  running: { label: 'Em andamento', icon: LoaderCircle, tone: 'text-info', spin: true },
};
