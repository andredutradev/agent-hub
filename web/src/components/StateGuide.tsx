import { Info } from 'lucide-react';
import { STATE_GROUPS, STATE_META, STATE_ORDER } from '../states';
import { Popover, usePopover } from './Popover';
import { StateBadge } from './StateBadge';

/** The "i" next to the state filters: what each state means, grouped by whether the agent uses the skill. */
export function StateGuide() {
  const { open, toggle, close } = usePopover<null>();
  return (
    <>
      <button
        type="button"
        className="icon-btn"
        aria-label="O que significa cada estado"
        title="O que significa cada estado"
        aria-haspopup="dialog"
        aria-expanded="false"
        onClick={(e) => toggle(e.currentTarget, null)}
      >
        <Info size={14} aria-hidden />
      </button>
      {open && (
        <Popover anchor={open.anchor} title="O que significa cada estado" onClose={close} width={560}>
          <p className="text-fg-2">O estado vale para cada skill em cada agente. A mesma skill pode ter mais de um.</p>
          {STATE_GROUPS.map((g) => (
            <section key={g.id} className="mt-4">
              <h3 className="mb-2 text-xs font-semibold text-fg-2">{g.title}</h3>
              <dl className="grid gap-x-3 gap-y-2.5 sm:grid-cols-[7.5rem_1fr]">
                {STATE_ORDER.filter((s) => STATE_META[s].group === g.id).map((s) => (
                  <div key={s} className="contents">
                    <dt>
                      <StateBadge state={s} />
                    </dt>
                    <dd className="text-pretty text-fg-2">{STATE_META[s].detail}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </Popover>
      )}
    </>
  );
}
