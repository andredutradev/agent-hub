import type { OpRequest } from './types.js';

export type PlanCode =
  | 'NOT_SHARED'
  | 'ALREADY_ACTIVE'
  | 'IS_OWN'
  | 'IS_PLUGIN'
  | 'NAME_TAKEN'
  | 'READ_ONLY'
  | 'READ_ONLY_AGENT'
  | 'CONFLICT'
  | 'NOT_FOUND'
  | 'STALE'
  | 'NOT_FIXABLE'
  | 'EXTERNAL_NEEDS_CONFIRM'
  | 'INVALID_INPUT';

/** A business rule refused a request while planning. `message` is pt-BR; `suggest` is a request the UI can offer instead. */
export class PlanError extends Error {
  constructor(
    readonly code: PlanCode,
    message: string,
    readonly suggest?: OpRequest,
  ) {
    super(message);
    this.name = 'PlanError';
  }
}
