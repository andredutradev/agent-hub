const DOTS = '••••';
const SENSITIVE_KEY = /token|key|secret|password|authorization/i;

export function maskValue(v: string): string {
  return v.length <= 4 ? DOTS : DOTS + v.slice(-4);
}

// key (optionally quoted) + assignment (= or :) + value (quoted, or unquoted with optional Basic/Bearer scheme)
const KV = new RegExp(
  String.raw`(?<![\w.-])(["']?)([\w.-]*(?:token|key|secret|password|authorization)[\w.-]*)\1(\s*[=:]\s*)` +
    String.raw`(?:"([^"\n]*)"|'([^'\n]*)'|((?:(?:Basic|Bearer)\s+)?[^\s,;}\])"']+))`,
  'gi',
);
const SCHEME = /(?<![\w-])(Basic|Bearer)(\s+)([A-Za-z0-9+/._~=-]+)/g;
const LONG_RUN = /(?<![A-Za-z0-9+/_=-])[A-Za-z0-9+/_-]{32,}={0,2}(?![A-Za-z0-9+/_-])/g;
const PLAIN_LITERAL = /^(?:true|false|null|\d+)$/i;

function maskCredential(raw: string): string {
  if (raw.startsWith(DOTS)) return raw;
  const m = /^(Basic|Bearer)(\s+)(.*)$/i.exec(raw);
  if (m) return m[3]!.startsWith(DOTS) ? raw : `${m[1]}${m[2]}${maskValue(m[3]!)}`;
  return maskValue(raw);
}

export function maskSecrets(text: string): string {
  let out = text.replace(KV, (match, q: string, key: string, sep: string, dq?: string, sq?: string, bare?: string) => {
    const head = `${q}${key}${q}${sep}`;
    if (dq !== undefined) return dq === '' ? match : `${head}"${maskCredential(dq)}"`;
    if (sq !== undefined) return sq === '' ? match : `${head}'${maskCredential(sq)}'`;
    if (bare === undefined || PLAIN_LITERAL.test(bare)) return match;
    return head + maskCredential(bare);
  });
  out = out.replace(SCHEME, (_m, scheme: string, sp: string, tok: string) =>
    tok.startsWith(DOTS) ? _m : `${scheme}${sp}${maskValue(tok)}`,
  );
  out = out.replace(LONG_RUN, (run) => (/\d/.test(run) && /[A-Za-z]/.test(run) ? maskValue(run) : run));
  return out;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function walk(v: unknown): unknown {
  if (typeof v === 'string') return maskSecrets(v);
  if (Array.isArray(v)) return v.map(walk);
  if (isPlainObject(v)) {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) {
      out[k] = typeof val === 'string' && SENSITIVE_KEY.test(k) ? (val === '' || val.startsWith(DOTS) ? val : maskValue(val)) : walk(val);
    }
    return out;
  }
  return v;
}

export function maskObject<T>(v: T): T {
  return walk(v) as T;
}
