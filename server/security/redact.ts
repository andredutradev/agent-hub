import type { Catalog } from '../packages/types.js';
import type { HealthIssue, Inventory, SkillCopy } from '../discovery/types.js';

const DOTS = '••••';
const SENSITIVE_KEY = /token|key|secret|password|authorization/i;

export function maskValue(v: string): string {
  return v.length <= 4 ? DOTS : DOTS + v.slice(-4);
}

const COUNT_KEY = /(?:max|min|num|total|prompt|completion|input|output)[_-]?tokens$|tokens?[_-]?(?:count|limit|used|budget)$/i;
const VALUE = String.raw`(?:"([^"\n]*)"|'([^'\n]*)'|([^\s"',;}\])]+(?:[ \t]+[^\s"',;}\])]+)*))`;
// key (optionally quoted) + assignment (= or :) + value (quoted or bare)
const KV = new RegExp(
  String.raw`(?<![\w.-])(["']?)([\w.-]*(?:token|key|secret|password|authorization)[\w.-]*)\1(\s*[=:]\s*)` + VALUE,
  'gi',
);
const SCHEME = /(?<![\w-])(Basic|Bearer)(\s+)([A-Za-z0-9+/._~=-]+)/gi;
const JWT = /\beyJ[\w-]+\.[\w-]+\.[\w-]+/g;
const LONG_RUN = /(?<![A-Za-z0-9+_=/.-])[A-Za-z0-9+_-]{32,}={0,2}(?![A-Za-z0-9+_/.-])/g;
const PLAIN_LITERAL = /^(?:true|false|null)$/i;
const DIGEST = /(authorization["']?\s*[:=]\s*["']?Digest\s+)([^\n]+)/gi;
const SCHEME_WORD = /^([A-Za-z][\w-]*)(\s+)(\S.*)$/;

function maskCredential(raw: string, isAuth: boolean): string {
  if (raw.startsWith(DOTS)) return raw;
  const m = SCHEME_WORD.exec(raw);
  if (m && (isAuth || /^(?:Basic|Bearer)$/i.test(m[1]!))) {
    return m[3]!.startsWith(DOTS) ? raw : `${m[1]}${m[2]}${maskValue(m[3]!)}`;
  }
  return maskValue(raw);
}

function shouldMaskRun(run: string): boolean {
  if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(run)) return false; // git SHAs / sha256 digests
  // identifier names (ENV_VAR_NAMES, snake_case_names): one letter case, words joined by '_'
  if (/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+){2,}$/.test(run) || /^[a-z][a-z0-9]*(?:_[a-z0-9]+){2,}$/.test(run)) return false;
  if (/[0-9+=]/.test(run)) return true;
  if (/[A-Z]/.test(run) && /[a-z]/.test(run)) return true;
  return /^[A-Z]+$/.test(run);
}

export function maskSecrets(text: string): string {
  let out = text.replace(DIGEST, (_m, head: string, rest: string) => head + maskValue(rest.trimEnd()));
  out = out.replace(KV, (match, q: string, key: string, sep: string, dq?: string, sq?: string, bare?: string) => {
    const isAuth = /authorization/i.test(key);
    const head = `${q}${key}${q}${sep}`;
    if (dq !== undefined) return dq === '' ? match : `${head}"${maskCredential(dq, isAuth)}"`;
    if (sq !== undefined) return sq === '' ? match : `${head}'${maskCredential(sq, isAuth)}'`;
    if (bare === undefined || PLAIN_LITERAL.test(bare) || COUNT_KEY.test(key)) return match;
    let value = bare;
    // '=' assignments end at whitespace (KEY=v cmd); ':' (and Authorization) may hold multi-word values
    if (!sep.includes(':') && !isAuth) value = bare.split(/\s/)[0]!;
    else if (isAuth) value = /^(?:[A-Za-z][\w-]*\s+)?[^\s,;}\])"']+/.exec(bare)![0];
    const rest = match.slice(head.length + value.length);
    const trimmed = value.replace(/\s+$/, '');
    return head + maskCredential(trimmed, isAuth) + value.slice(trimmed.length) + rest;
  });
  out = out.replace(SCHEME, (m, scheme: string, sp: string, tok: string) => {
    if (tok.startsWith(DOTS)) return m;
    const plainWord = /^[a-z]+$/.test(tok); // prose like "basic authentication"
    if (plainWord && tok.length < 24) return m;
    return `${scheme}${sp}${maskValue(tok)}`;
  });
  out = out.replace(JWT, (t) => maskValue(t));
  out = out.replace(LONG_RUN, (run) => (shouldMaskRun(run) ? maskValue(run) : run));
  return out;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function walk(v: unknown, sensitive: boolean): unknown {
  if (typeof v === 'string') {
    if (!sensitive) return maskSecrets(v);
    return v === '' || v.startsWith(DOTS) ? v : maskValue(v);
  }
  if (typeof v === 'number' || typeof v === 'bigint') return sensitive ? maskValue(String(v)) : v;
  if (Array.isArray(v)) return v.map((x) => walk(x, sensitive));
  if (isPlainObject(v)) {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) {
      out[k] = walk(val, sensitive || (SENSITIVE_KEY.test(k) && !COUNT_KEY.test(k)));
    }
    return out;
  }
  return v;
}

export function maskObject<T>(v: T): T {
  return walk(v, false) as T;
}

const MASKED_FILES = new Set(['settings.json', 'config.toml']);

/** Config files (settings.json / config.toml, by name) are shown masked; `masked` says whether that changed the text. */
export function maskedFileView(path: string, text: string): { content: string; masked: boolean } {
  const name = path.split(/[\\/]/).pop()!.toLowerCase();
  if (!MASKED_FILES.has(name)) return { content: text, masked: false };
  const content = maskSecrets(text);
  return { content, masked: content !== text };
}

/**
 * What GET /api/inventory shows. Only fields that can hold a secret are masked: frontmatter free text and the MCP
 * command line. Names, paths, ids, link targets and copy ids stay intact: the panel sends them back in ops, and a
 * name like `…-review-v2` must not turn into `••••w-v2`.
 */
export function maskInventory(inv: Inventory): Inventory {
  return {
    ...inv,
    skills: inv.skills.map((s) => ({
      ...s,
      copies: s.copies.map((c) => ({ ...c, frontmatter: maskFrontmatter(c.frontmatter) })),
    })),
    mcp: inv.mcp.map((m) => (m.command === undefined ? m : { ...m, command: maskSecrets(m.command) })),
  };
}

/** What GET /api/packages shows: the free text of skills and playbooks masked, names and ids intact. */
export function maskCatalog(c: Catalog): Catalog {
  return {
    ...c,
    skills: c.skills.map((s) => ({
      ...s,
      ...(s.description === undefined ? {} : { description: maskSecrets(s.description) }),
      copy: { ...s.copy, frontmatter: maskFrontmatter(s.copy.frontmatter) },
    })),
    playbooks: c.playbooks.map((p) => ({ ...p, title: maskSecrets(p.title), description: maskSecrets(p.description) })),
  };
}

function maskFrontmatter(fm: SkillCopy['frontmatter']): SkillCopy['frontmatter'] {
  const out: SkillCopy['frontmatter'] = { ...fm, errors: fm.errors.map(maskSecrets) };
  if (fm.description !== undefined) out.description = maskSecrets(fm.description);
  return out;
}

/** Issue kinds whose detail quotes file content (the others are built from names and paths only). */
const FREE_TEXT_DETAIL = new Set<HealthIssue['kind']>(['invalid-frontmatter', 'secret-in-config']);

/** What GET /api/health shows: detail text quoted from files is masked; ids, titles and paths stay intact. */
export function maskHealth(issues: HealthIssue[]): HealthIssue[] {
  return issues.map((i) => (FREE_TEXT_DETAIL.has(i.kind) ? { ...i, detail: maskSecrets(i.detail) } : i));
}
