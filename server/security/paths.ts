import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize, sep } from 'node:path';
import type { Ctx } from '../ctx.js';

export type PolicyCode = 'OUTSIDE_ROOTS' | 'READ_ONLY' | 'INVALID_PATH' | 'EXTERNAL_NEEDS_CONFIRM';

export class PolicyError extends Error {
  readonly code: PolicyCode;
  constructor(code: PolicyCode, message: string) {
    super(message);
    this.name = 'PolicyError';
    this.code = code;
  }
}

export class InvalidName extends Error {
  constructor(message: string) {
    super(`InvalidName: ${message}`);
    this.name = 'InvalidName';
  }
}

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function validateSkillName(n: string): void {
  if (typeof n !== 'string' || !NAME_RE.test(n) || n === '..' || n.includes('/') || n.includes('\0')) {
    throw new InvalidName(`nome de skill inválido: ${JSON.stringify(n)}`);
  }
}

function inside(root: string, p: string): boolean {
  return p === root || p.startsWith(root + sep);
}

/** Absolute, normalized, no NUL, no '..' segment (a '..' next to a link could escape lexically). */
function clean(p: string): string {
  if (typeof p !== 'string' || p.includes('\0')) throw new PolicyError('INVALID_PATH', 'caminho inválido');
  if (!isAbsolute(p)) throw new PolicyError('INVALID_PATH', `caminho não absoluto: ${p}`);
  if (p.split(/[\\/]/).includes('..')) throw new PolicyError('OUTSIDE_ROOTS', `'..' não é permitido: ${p}`);
  return normalize(p);
}

/**
 * realpath of the nearest existing ancestor plus the missing tail.
 * A dangling link anywhere on the way is rejected: writing "through" it would create files at its target.
 */
function resolveReal(p: string): string {
  const tail: string[] = [];
  let cur = p;
  for (;;) {
    try {
      return join(realpathSync(cur), ...tail);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') throw new PolicyError('INVALID_PATH', `caminho não resolvível (${code}): ${p}`);
    }
    let exists = true;
    try {
      lstatSync(cur);
    } catch {
      exists = false;
    }
    if (exists) throw new PolicyError('INVALID_PATH', `link quebrado: ${cur}`);
    const parent = dirname(cur);
    if (parent === cur) throw new PolicyError('INVALID_PATH', `caminho não resolvível: ${p}`);
    tail.unshift(basename(cur));
    cur = parent;
  }
}

/** A root as configured and as the filesystem really sees it (/var vs /private/var). */
type Root = { raw: string; real: string; file?: boolean };

function mkRoot(p: string, file = false): Root {
  const raw = normalize(p);
  return { raw, real: resolveReal(raw), ...(file ? { file: true } : {}) };
}

function hit(roots: Root[], p: string): boolean {
  // a file root (instructions, settings, config) matches only itself, never "children"
  return roots.some((r) => (r.file ? p === r.real || p === r.raw : inside(r.real, p) || inside(r.raw, p)));
}

function uniq(roots: Root[]): Root[] {
  const seen = new Set<string>();
  return roots.filter((r) => (seen.has(r.real + '\0' + r.raw) ? false : (seen.add(r.real + '\0' + r.raw), true)));
}

export class PathPolicy {
  readonly writeRoots: string[];
  readonly readOnlyRoots: string[];
  private readonly write: Root[];
  private readonly readOnly: Root[];
  private readonly known: Root[];
  private readonly linkRoots: string[];

  constructor(ctx: Ctx) {
    const { config, hubDir, home } = ctx;
    const homeReal = resolveReal(normalize(home));
    const write: Root[] = [];
    const ro: Root[] = [];
    const known: Root[] = [];
    const w = (p: string, file = false) => write.push(mkRoot(p, file));
    const r = (p: string, file = false) => ro.push(mkRoot(p, file));

    w(config.shared.skills);
    w(config.shared.instructions, true);
    w(hubDir);
    r(config.shared.lock, true);
    r(dirname(config.shared.marketplace));
    known.push(mkRoot(config.shared.skills));

    const linkRoots: string[] = [];
    for (const a of config.agents) {
      for (const sr of a.skillRoots) {
        known.push(mkRoot(sr.path));
        if (sr.mode === 'write' && a.writable) w(sr.path);
        if (sr.mode === 'read') r(sr.path);
        for (const ex of sr.exclude ?? []) r(join(sr.path, ex));
      }
      if (a.plugins?.kind === 'claude') {
        w(a.plugins.settings, true);
        r(a.plugins.cache);
      } else if (a.plugins?.kind === 'codex') {
        w(a.plugins.config, true);
        r(a.plugins.cache);
      }
      if (a.detect) r(a.detect);
      if (a.instructions) {
        // link-path root: the link itself (never followed), identified by real parent + basename
        const raw = normalize(a.instructions);
        linkRoots.push(join(resolveReal(dirname(raw)), basename(raw)));
      }
    }

    for (const root of write) {
      if (root.real === homeReal || root.raw === normalize(home)) {
        throw new Error(`write root must not be the home directory: ${root.raw}`);
      }
    }

    this.write = uniq(write);
    this.readOnly = uniq(ro);
    this.known = uniq([...known, ...this.write, ...this.readOnly]);
    this.linkRoots = linkRoots;
    this.writeRoots = [...new Set(this.write.map((x) => x.real))];
    this.readOnlyRoots = [...new Set(this.readOnly.map((x) => x.real))];
  }

  async assertWritable(p: string, o: { allowExternal?: boolean } = {}): Promise<string> {
    const lex = clean(p);
    const real = resolveReal(lex);
    if (hit(this.readOnly, real) || hit(this.readOnly, lex)) throw new PolicyError('READ_ONLY', `somente leitura: ${p}`);
    if (hit(this.write, real)) return real;
    if (hit(this.write, lex)) {
      if (o.allowExternal) return real;
      throw new PolicyError('EXTERNAL_NEEDS_CONFIRM', `o link aponta para fora das pastas conhecidas: ${real}`);
    }
    throw new PolicyError('OUTSIDE_ROOTS', `fora das pastas permitidas: ${p}`);
  }

  /** Validates the link itself (real parent + basename); never follows the final component. */
  async assertLinkPath(p: string): Promise<string> {
    const lex = clean(p);
    const base = basename(lex);
    if (!base || lex === dirname(lex)) throw new PolicyError('INVALID_PATH', `caminho inválido: ${p}`);
    const cand = join(resolveReal(dirname(lex)), base);
    if (hit(this.readOnly, cand) || hit(this.readOnly, lex)) throw new PolicyError('READ_ONLY', `somente leitura: ${p}`);
    if (this.linkRoots.includes(cand)) return cand;
    const strictlyInside = this.write.some((r) => !r.file && inside(r.real, cand) && cand !== r.real);
    if (strictlyInside) return cand;
    throw new PolicyError('OUTSIDE_ROOTS', `fora das pastas permitidas: ${p}`);
  }

  isReadOnly(p: string): boolean {
    let lex: string;
    try {
      lex = clean(p);
    } catch {
      return false;
    }
    if (hit(this.readOnly, lex)) return true;
    try {
      return hit(this.readOnly, resolveReal(lex));
    } catch {
      return false;
    }
  }

  isInsideKnownRoot(real: string): boolean {
    return hit(this.known, normalize(real));
  }
}
