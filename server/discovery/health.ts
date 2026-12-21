import { open, readdir, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Ctx } from '../ctx.js';
import { maskSecrets } from '../security/redact.js';
import { PathPolicy } from '../security/paths.js';
import type { HealthIssue, Inventory, SkillCopy } from './types.js';

const STRAY = /\.(bak|orig|old)(-.*)?$|\.bak-/;
const MAX_CONFIG_BYTES = 1024 * 1024;
const MAX_DETAIL_LINES = 3;
const MAX_LINE = 200;
const RANK = { error: 0, warn: 1, info: 2 } as const;

function issue(
  kind: HealthIssue['kind'],
  severity: HealthIssue['severity'],
  title: string,
  detail: string,
  paths: string[],
  fixable: boolean,
): HealthIssue {
  return { id: `${kind}:${paths.join('|')}`, kind, severity, title, detail, paths, fixable };
}

async function realOrSelf(p: string): Promise<string> {
  try {
    return await realpath(p);
  } catch {
    return p;
  }
}

async function readCapped(path: string): Promise<string | null> {
  try {
    const fh = await open(path, 'r');
    try {
      const buf = Buffer.alloc(MAX_CONFIG_BYTES);
      const { bytesRead } = await fh.read(buf, 0, MAX_CONFIG_BYTES, 0);
      return buf.subarray(0, bytesRead).toString('utf8');
    } finally {
      await fh.close();
    }
  } catch {
    return null;
  }
}

async function strayBackups(ctx: Ctx): Promise<HealthIssue[]> {
  const writeRoots = new Set(new PathPolicy(ctx).writeRoots);
  const dirs = new Map<string, string>(); // real dir -> dir as configured
  const add = async (d: string) => dirs.set(await realOrSelf(d), d);
  for (const r of writeRoots) await add(r);
  for (const a of ctx.config.agents) {
    if (a.instructions) await add(dirname(a.instructions));
    if (a.plugins?.kind === 'claude') await add(dirname(a.plugins.settings));
    if (a.plugins?.kind === 'codex') await add(dirname(a.plugins.config));
  }
  const out: HealthIssue[] = [];
  for (const [real, dir] of dirs) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue; // not a directory (file roots) or missing
    }
    const fixable = writeRoots.has(real);
    for (const e of entries) {
      if (e.isDirectory() || !STRAY.test(e.name)) continue;
      const path = join(dir, e.name);
      out.push(
        issue(
          'stray-backup',
          'info',
          `Cópia de segurança esquecida: ${e.name}`,
          fixable
            ? 'Arquivo de backup solto numa pasta gerenciada. Pode ir para a lixeira.'
            : 'Arquivo de backup solto fora das pastas gerenciadas. Remova manualmente se não precisar.',
          [path],
          fixable,
        ),
      );
    }
  }
  return out;
}

async function secretsInConfig(ctx: Ctx): Promise<HealthIssue[]> {
  const files = new Set<string>();
  for (const a of ctx.config.agents) {
    if (a.plugins?.kind === 'claude') files.add(a.plugins.settings);
    if (a.plugins?.kind === 'codex') files.add(a.plugins.config);
  }
  const out: HealthIssue[] = [];
  for (const file of files) {
    const text = await readCapped(file);
    if (text === null) continue;
    const masked = maskSecrets(text);
    if (masked === text) continue;
    const before = text.split('\n');
    const after = masked.split('\n');
    const changed: string[] = [];
    for (let i = 0; i < after.length && changed.length < MAX_DETAIL_LINES; i++) {
      if (after[i] !== before[i]) changed.push(after[i]!.trim().slice(0, MAX_LINE));
    }
    out.push(
      issue(
        'secret-in-config',
        'error',
        `Segredo em texto puro em ${file.split('/').pop()}`,
        `Valores sensíveis (mascarados aqui): ${changed.join(' | ')}`,
        [file],
        false,
      ),
    );
  }
  return out;
}

export async function findHealthIssues(inv: Inventory, ctx: Ctx): Promise<HealthIssue[]> {
  const out: HealthIssue[] = [];
  const agentName = new Map(inv.agents.map((a) => [a.id, a.name]));
  const writableAgent = new Set(ctx.config.agents.filter((a) => a.writable).map((a) => a.id));
  const policy = new PathPolicy(ctx);
  // the trash fix moves the link itself: only in a write root (not a plugin cache) of the shared folder or of a
  // writable agent, and never inside a read-only folder
  const linkFixable = (c: SkillCopy) =>
    c.root.mode === 'write' &&
    c.root.plugin === undefined &&
    (c.root.owner === 'shared' || writableAgent.has(c.root.owner)) &&
    !policy.isReadOnly(c.path);

  for (const skill of inv.skills) {
    const byId = new Map(skill.copies.map((c) => [c.id, c]));
    for (const c of skill.copies) {
      if (c.isLink && c.realPath === null) {
        out.push(
          issue(
            'broken-link',
            'error',
            `Link quebrado: ${c.name}`,
            `O link aponta para ${c.linkTarget ?? 'um destino que não existe'}.`,
            [c.path],
            linkFixable(c),
          ),
        );
        continue;
      }
      if (c.frontmatter.errors.length > 0) {
        out.push(
          issue('invalid-frontmatter', 'warn', `Skill com problema: ${c.name}`, c.frontmatter.errors.join('; '), [c.path], false),
        );
        continue;
      }
      const fmName = c.frontmatter.name;
      if (fmName === undefined || fmName === '') continue;
      const dirName = c.name.includes(':') ? c.name.slice(c.name.lastIndexOf(':') + 1) : c.name;
      if (fmName !== dirName) {
        out.push(
          issue('name-mismatch', 'info', `Nome diferente da pasta: ${dirName}`, `O frontmatter diz "${fmName}", mas a pasta se chama "${dirName}".`, [c.path], false),
        );
      }
    }
    const dups = new Map<string, { agents: string[]; paths: string[] }>();
    for (const a of inv.agents) {
      const cell = skill.cells[a.id];
      if (!cell?.states.includes('duplicate')) continue;
      const paths = cell.copyIds.map((id) => byId.get(id)?.path).filter((p): p is string => p !== undefined);
      const key = paths.join('|');
      const entry = dups.get(key) ?? { agents: [], paths };
      entry.agents.push(a.name);
      dups.set(key, entry);
    }
    for (const { agents, paths } of dups.values()) {
      out.push(
        issue(
          'duplicate',
          'warn',
          `Duplicada em ${agents.join(', ')}: ${skill.name}`,
          'Há mais de uma cópia diferente desta skill visível para o agente.',
          paths,
          false,
        ),
      );
    }
  }

  for (const [agent, info] of Object.entries(inv.instructions.perAgent)) {
    if (!info.exists || info.isLinkToShared) continue;
    // the fix trashes the file and links it: only for a writable agent whose file is not in a read-only folder
    const fixable = writableAgent.has(agent) && !policy.isReadOnly(info.path);
    out.push(
      issue(
        'instructions-unlinked',
        'warn',
        `Instruções de ${agentName.get(agent) ?? agent} não usam o arquivo compartilhado`,
        'O arquivo de instruções existe, mas não é um link para as instruções compartilhadas.',
        [info.path],
        fixable,
      ),
    );
  }

  out.push(...(await strayBackups(ctx)), ...(await secretsInConfig(ctx)));

  const unique = new Map(out.map((i) => [i.id, i]));
  return [...unique.values()].sort((a, b) => RANK[a.severity] - RANK[b.severity] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
