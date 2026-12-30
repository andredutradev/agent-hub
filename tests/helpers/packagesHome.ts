/** A small package library for fake homes: clean packages, a repository full of copies, playbooks in both formats. */
import type { FakeHomeSpec } from './fakeHome.js';

const md = (name: string, description = 'Uma skill do pacote') => `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`;
const R = '~/dev/skill-packages';

export const HAND_PLAYBOOK = `# Playbook: Refatoração

Plano escrito à mão, em fases.

\`\`\`bash
for item in "unslop:design/unslop/skills/unslop" "taste:design/taste/skills/taste-skill"; do ln -s "$item"; done
\`\`\`

Veja também design/taste/skills/taste-skill/subskills/brand-mark/SKILL.md e design/unslop-outro.
`;

export const PACKAGES_HOME: FakeHomeSpec = {
  [`${R}/README.md`]: '# Pacotes\n',
  [`${R}/design/unslop/skills/unslop/SKILL.md`]: md('unslop', 'Tira a cara de IA das telas'),
  [`${R}/design/unslop/.claude/skills/unslop/SKILL.md`]: md('unslop'),
  [`${R}/design/taste/skills/taste-skill/SKILL.md`]: md('design-taste'),
  [`${R}/design/taste/skills/taste-skill/subskills/brand-mark/SKILL.md`]: md('taste-brand-mark'),
  [`${R}/design/antialgorithm/SKILL.md`]: md('antialgorithm'),
  [`${R}/design/antialgorithm/skills/copia/SKILL.md`]: md('copia'),
  [`${R}/design/so-referencias/README.md`]: '# Sem skills\n',
  [`${R}/dev/everything/skills/tdd/SKILL.md`]: md('tdd'),
  [`${R}/dev/everything/skills/review/SKILL.md`]: md('review'),
  [`${R}/dev/everything/docs/pt/skills/tdd/SKILL.md`]: md('tdd'),
  [`${R}/dev/everything/node_modules/x/skills/y/SKILL.md`]: md('y'),
  [`${R}/dev/understand/plugin/skills/explain/SKILL.md`]: md('explain'),
  [`${R}/dev/linked`]: { link: '~/outside-package' },
  '~/outside-package/skills/fora/SKILL.md': md('fora'),
  [`${R}/playbooks/README.md`]: '# Playbooks\n',
  [`${R}/playbooks/refatoracao/PLAYBOOK.md`]: HAND_PLAYBOOK,
};
