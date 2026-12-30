import type { Inventory, PackageSkill } from '../../types';
import { OpenEditorButton } from '../../components/SkillPlace';
import { DrawerShell, DrawerTop } from '../SkillDetail';
import { SkillSections } from './panels';

/** Detail of a library skill on the Skills screen: the same sections the canvas shows. */
export function LibraryDrawer({ inv, skill, onClose }: { inv: Inventory; skill: PackageSkill; onClose: () => void }) {
  return (
    <DrawerShell label={`Detalhe da skill ${skill.name}`} onClose={onClose}>
      <DrawerTop title={skill.name} onClose={onClose}>
        <p className="mt-0.5 text-xs text-fg-2">Skill de {skill.package ?? `playbooks/${skill.playbook}`}</p>
      </DrawerTop>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <SkillSections skill={skill} inv={inv} />
      </div>
      <div className="flex gap-2 border-t border-line px-4 py-3">
        <OpenEditorButton copy={skill.copy} />
      </div>
    </DrawerShell>
  );
}
