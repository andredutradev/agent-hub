/** Fake home for the e2e smoke test: every state shown, `neumorphism` shared but not yet active in Claude. Never the real home. */
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { makeFakeHome } from './fakeHome.js';
import { PACKAGES_HOME } from './packagesHome.js';

/** Claude's synced skills: a bucket folder (marked by a sibling `.bucket-<folder>` file) with the skills inside. */
const BUCKET = 'c0ffee00-0000-4000-8000-000000000001_c0ffee00-0000-4000-8000-000000000002';
const md = (n: string, d = 'Uma skill de exemplo', extra = '') => `---\nname: ${n}\ndescription: ${d}\n---\n\n# ${n}\n${extra}\n`;

export async function buildE2eHome(): Promise<{ home: string; cleanup(): Promise<void> }> {
  const fh = await makeFakeHome({
  ...PACKAGES_HOME,
  ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`~/dev/skill-packages/dev/colecao-grande/skills/receita-${i + 1}/SKILL.md`, md(`receita-${i + 1}`)])),
  '~/.agents/skills/ui-review/SKILL.md': md('ui-review', 'Revisa interfaces'),
  '~/.agents/skills/neumorphism/SKILL.md': md('neumorphism'),
  '~/.agents/skills/brainstorming-lite/SKILL.md': md('brainstorming-lite'),
  '~/.agents/skills/copywriting/SKILL.md': md('copywriting'),
  '~/.agents/skills/seo-review/SKILL.md': md('seo-review'),
  '~/.agents/AGENTS.md': '# Instruções compartilhadas\n',
  '~/.agents/.skill-lock.json': JSON.stringify({ skills: { 'ui-review': {} } }),
  '~/.claude/skills/graphify/SKILL.md': md('graphify', 'Grafo', 'versão claude'),
  '~/.claude/skills/frontend-design/SKILL.md': md('frontend-design'),
  '~/.claude/skills/bad-front/SKILL.md': '---\nname: [oops\n---\n',
  '~/.claude/skills/old.bak': 'backup solto',
  [`~/.claude/skills/synced/.bucket-${BUCKET}`]: '',
  [`~/.claude/skills/synced/${BUCKET}/docx/SKILL.md`]: md('docx', 'Documentos (sincronizada)'),
  [`~/.claude/skills/synced/${BUCKET}/deep-research/SKILL.md`]: md('deep-research', 'Pesquisa (sincronizada)'),
  '~/.claude/settings.json': JSON.stringify({ enabledPlugins: { 'superpowers@claude-plugins-official': true, 'other@mk': false } }, null, 2) + '\n',
  '~/.claude/plugins/cache/claude-plugins-official/superpowers/7.0.2/skills/brainstorming/SKILL.md': md('brainstorming'),
  '~/.claude/plugins/cache/claude-plugins-official/superpowers/7.0.2/skills/writing-plans/SKILL.md': md('writing-plans'),
  '~/.codex/skills/graphify/SKILL.md': md('graphify', 'Grafo', 'versão codex'),
  '~/.codex/skills/ui-review/SKILL.md': md('ui-review', 'Revisa interfaces', 'cópia diferente'),
  '~/.codex/skills/.system/skill-installer/SKILL.md': md('skill-installer'),
  '~/.codex/AGENTS.md': '# Instruções do Codex (arquivo próprio)\n',
  '~/.gemini/antigravity-acp/builtin/skills/ag-skill/SKILL.md': md('ag-skill'),
  '~/.gemini/antigravity-acp/builtin/skills/ag-docs/SKILL.md': md('ag-docs'),
  '~/.copilot/config.json': '{}',
});
const { home } = fh;
await writeFile(
  join(home, '.claude/plugins/installed_plugins.json'),
  JSON.stringify({
    plugins: {
      'superpowers@claude-plugins-official': [
        { installPath: join(home, '.claude/plugins/cache/claude-plugins-official/superpowers/7.0.2'), version: '7.0.2' },
      ],
    },
  }),
);
await symlink('../../.agents/skills/ui-review', join(home, '.claude/skills/ui-review'));
await symlink('../../.agents/skills/copywriting', join(home, '.claude/skills/copywriting'));
await symlink('../../.agents/skills/gone-skill', join(home, '.claude/skills/gone-skill'));
await symlink('../.agents/AGENTS.md', join(home, '.claude/CLAUDE.md'));
const ext = join(home, 'external-store/monisystem-desk');
await mkdir(ext, { recursive: true });
await writeFile(join(ext, 'SKILL.md'), md('monisystem-desk'));
await symlink(ext, join(home, '.agents/skills/monisystem-desk'));
await symlink(ext, join(home, '.claude/skills/monisystem-desk'));
await writeFile(
  join(home, '.codex/config.toml'),
  `# Codex config (fake)\nmodel = "gpt-5"\n\n[[skills.config]]\npath = "${join(home, '.agents/skills/seo-review/SKILL.md')}"\nenabled = false\n\n` +
    `[plugins."figma@openai-curated"] # design\nenabled = true\n\n[plugins."notion@openai-curated"]\nenabled = false\n\n` +
    `[mcp_servers.docs]\ncommand = "npx"\nargs = ["-y", "docs-mcp", "--token", "ghp_abcdefghijklmnopqrstuvwxyz0123456789"]\n`,
);
await mkdir(join(home, '.codex/plugins/cache/openai-curated/figma/1.2.0/skills/figma-use'), { recursive: true });
await writeFile(join(home, '.codex/plugins/cache/openai-curated/figma/1.2.0/skills/figma-use/SKILL.md'), md('figma-use'));
await writeFile(
  join(home, '.claude.json'),
  JSON.stringify({ mcpServers: { github: { command: 'docker', args: ['run', '-e', 'Bearer sk-live-0123456789abcdef0123456789abcdef'] }, local: { command: 'node', args: ['srv.js'] } } }),
);
return { home, cleanup: fh.cleanup };
}
