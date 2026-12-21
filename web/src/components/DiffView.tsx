import { useMemo } from 'react';
import { sideBySide, type DiffSide } from '../screens/skill-data';
import { plural } from './ui';

/** Side-by-side line diff (`diffLines` from the `diff` package). Changed lines are marked by a sign, not only by color. */
export function DiffView({ a, b, labelA = 'A', labelB = 'B' }: { a: string; b: string; labelA?: string; labelB?: string }) {
  const rows = useMemo(() => sideBySide(a, b), [a, b]);
  const changes = rows.filter((r) => r.kind === 'change').length;
  return (
    <div className="diff-view overflow-hidden rounded-lg border border-line">
      <p className="border-b border-line bg-surface-2 px-3 py-1.5 text-xs text-fg-2" aria-live="polite">
        {changes === 0 ? 'Os dois lados são iguais' : plural(changes, 'linha diferente', 'linhas diferentes')}
      </p>
      <div className="max-h-[60vh] overflow-auto">
        <table className="w-full table-fixed border-collapse font-mono text-2xs leading-relaxed">
          <colgroup>
            <col className="w-10" />
            <col />
            <col className="w-10" />
            <col />
          </colgroup>
          <thead className="sticky top-0 z-[1] bg-surface">
            <tr className="text-left font-sans text-xs font-medium text-fg-2">
              <th scope="col" colSpan={2} className="border-b border-line px-3 py-1.5 font-medium [overflow-wrap:anywhere]">
                {labelA}
              </th>
              <th scope="col" colSpan={2} className="border-b border-l border-line px-3 py-1.5 font-medium [overflow-wrap:anywhere]">
                {labelB}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <Side side={r.left} kind={r.kind === 'change' ? 'del' : 'same'} />
                <Side side={r.right} kind={r.kind === 'change' ? 'add' : 'same'} border />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Side({ side, kind, border = false }: { side: DiffSide; kind: 'same' | 'del' | 'add'; border?: boolean }) {
  const tone = side === null ? 'diff-empty' : kind === 'same' ? '' : `diff-${kind}`;
  return (
    <>
      <td className={`num px-1.5 text-right align-top text-fg-3 select-none ${border ? 'border-l border-line' : ''} ${tone}`}>{side?.n ?? ''}</td>
      <td className={`px-2 align-top whitespace-pre-wrap text-fg [overflow-wrap:anywhere] ${tone}`}>
        {side && kind !== 'same' && (
          <span className="diff-sign select-none" aria-hidden>
            {kind === 'del' ? '−' : '+'}
          </span>
        )}
        {side && kind !== 'same' && <span className="sr-only">{kind === 'del' ? 'removida: ' : 'adicionada: '}</span>}
        {side?.text}
      </td>
    </>
  );
}
