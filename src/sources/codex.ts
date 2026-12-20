// Codex numeric metadata only. No messages or tool inputs are retained.
import { createReadStream } from 'node:fs';
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createInterface } from 'node:readline';
import { dataDir } from '../cache.ts';
import { loadConfig } from '../config.ts';
import { pathKey, toNative } from '../paths.ts';
import { projectRootOf } from '../repo.ts';

export interface OtherUsage {
  input: number;
  cachedInput: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
}
export interface OtherRecord {
  provider: 'codex' | 'agy';
  key: string;
  ts: number;
  model: string;
  session: string;
  repo: string | null;
  role: 'implement' | 'review' | null;
  usage: OtherUsage;
}
export interface LimitWindow {
  usedPercent: number;
  windowMinutes: number | null;
  resetsAt: number | null;
}
export interface LimitSample {
  provider: 'codex';
  ts: number;
  primary: LimitWindow | null;
  secondary: LimitWindow | null;
}
export const otherTokens = (u: OtherUsage) => u.input + u.cachedInput + u.cacheWrite + u.output + u.reasoning;
const num = (v: unknown): number => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0;

/** Aliases apply before repository detection; only complete path components match. */
export function otherRepo(cwd: string, aliases: Record<string, string> = {}): string | null {
  let p = toNative(cwd);
  if (!p) return null;
  const matches = Object.entries(aliases).flatMap(([from, to]) => {
    const src = toNative(from), dst = toNative(to);
    return src && dst ? [{ src, dst }] : [];
  }).sort((a, b) => b.src.length - a.src.length);
  for (const { src, dst } of matches) {
    if (pathKey(p) === pathKey(src) || pathKey(p).startsWith(pathKey(src.endsWith(path.sep) ? src : src + path.sep))) {
      p = path.join(dst, p.slice(src.length).replace(/^[/\\]+/, ''));
      return mainRepo(projectRootOf(p) ?? dst);
    }
  }
  const root = projectRootOf(p);
  return root ? mainRepo(root) : null;
}

function mainRepo(root: string): string {
  try {
    const git = path.join(root, '.git');
    if (statSync(git).isFile()) {
      const m = /^gitdir:\s*(.+)\s*$/m.exec(readFileSync(git, 'utf8'));
      if (m) {
        const dir = path.resolve(root, m[1].trim());
        if (path.basename(path.dirname(dir)) === 'worktrees' && path.basename(path.dirname(path.dirname(dir))) === '.git') {
          const main = path.dirname(path.dirname(path.dirname(dir)));
          return projectRootOf(main) ?? main;
        }
      }
    }
  } catch {}
  return root;
}

function limitWindow(v: any, ts: number): LimitWindow | null {
  if (!v || typeof v.used_percent !== 'number' || !Number.isFinite(v.used_percent)) return null;
  return {
    usedPercent: v.used_percent,
    windowMinutes: typeof v.window_minutes === 'number' ? v.window_minutes : null,
    resetsAt: typeof v.resets_at === 'number' ? v.resets_at * 1000 :
      typeof v.resets_in_seconds === 'number' ? ts + v.resets_in_seconds * 1000 : null,
  };
}

const fields = ['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens', 'reasoning_output_tokens', 'total_tokens'] as const;
type Counts = Record<typeof fields[number], number>;
const counts = (v: any): Counts => Object.fromEntries(fields.map(k => [k, num(v?.[k])])) as Counts;

export async function parseCodexFile(file: string, aliases: Record<string, string> = {}): Promise<{ records: OtherRecord[]; limits: LimitSample[] }> {
  const records: OtherRecord[] = [], limits: LimitSample[] = [];
  let session = path.basename(file, '.jsonl'), cwd = '', model = 'codex-unknown';
  let role: OtherRecord['role'] = null, previous: Counts | null = null, lineNo = 0;
  const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of lines) {
    lineNo++;
    let row: any;
    try { row = JSON.parse(line); } catch { continue; }
    const p = row?.payload;
    if (!p) continue;
    if (row.type === 'session_meta') {
      session = p.session_id ?? p.id ?? session;
      cwd = typeof p.cwd === 'string' ? p.cwd : cwd;
      model = typeof p.model === 'string' ? p.model : model;
    } else if (row.type === 'turn_context') {
      cwd = typeof p.cwd === 'string' ? p.cwd : cwd;
      model = typeof p.model === 'string' ? p.model : model;
      const sandbox = typeof p.sandbox_policy === 'string' ? p.sandbox_policy : p.sandbox_policy?.type;
      role = sandbox === 'read-only' ? 'review' : sandbox === 'workspace-write' ? 'implement' : null;
    } else if (row.type === 'event_msg' && p.type === 'token_count') {
      const ts = Date.parse(row.timestamp);
      if (!Number.isFinite(ts)) continue;
      if (p.rate_limits && (!p.rate_limits.limit_id || p.rate_limits.limit_id === 'codex')) {
        const primary = limitWindow(p.rate_limits.primary, ts), secondary = limitWindow(p.rate_limits.secondary, ts);
        if (primary || secondary) limits.push({ provider: 'codex', ts, primary, secondary });
      }
      if (!p.info?.total_token_usage) continue;
      const total = counts(p.info.total_token_usage);
      const reset = previous && fields.some(k => total[k] < previous![k]);
      // After a counter reset, last_token_usage is this turn; without it the new total is the best we have.
      const delta = reset ? (p.info.last_token_usage ? counts(p.info.last_token_usage) : { ...total }) : counts(null);
      if (!reset) for (const k of fields) delta[k] = total[k] - (previous?.[k] ?? 0);
      previous = total;
      const usage: OtherUsage = {
        input: Math.max(0, delta.input_tokens - delta.cached_input_tokens), cachedInput: delta.cached_input_tokens,
        // Codex output_tokens already include reasoning_output_tokens; keep them disjoint so otherTokens() counts each once.
        cacheWrite: delta.cache_write_input_tokens, output: Math.max(0, delta.output_tokens - delta.reasoning_output_tokens), reasoning: delta.reasoning_output_tokens,
      };
      if (!Object.values(usage).some(v => v > 0)) continue;
      records.push({ provider: 'codex', key: `${session}:${lineNo}`, ts, model, session, repo: otherRepo(cwd, aliases), role, usage });
    }
  }
  return { records, limits };
}

export function codexFiles(root = path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex'), 'sessions')): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    try {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.isFile() && /^rollout-.*\.jsonl$/.test(e.name)) files.push(p);
      }
    } catch {}
  };
  walk(root);
  return files.sort();
}

/** Cache invalidates on metadata or alias changes. Cached content contains numeric records only. */
export async function loadCodex(files = codexFiles(), noCache = false, aliases = loadConfig().aliases ?? {}) {
  const file = path.join(dataDir(), 'cache', 'codex-v2.json'); // bump when parse results change (v2: output excludes reasoning)
  const aliasKey = JSON.stringify(aliases);
  type Entry = Awaited<ReturnType<typeof parseCodexFile>> & { size: number; mtimeMs: number };
  let old: Record<string, Entry> = {};
  if (!noCache) try {
    const cache = JSON.parse(readFileSync(file, 'utf8'));
    if (cache.aliasKey === aliasKey && cache.files && typeof cache.files === 'object') old = cache.files;
  } catch {}
  const next: Record<string, Entry> = {};
  let reparsed = 0;
  for (const f of files) {
    try {
      const st = statSync(f), prev = old[f];
      next[f] = prev && prev.size === st.size && prev.mtimeMs === st.mtimeMs ? prev :
        { ...await parseCodexFile(f, aliases), size: st.size, mtimeMs: st.mtimeMs };
      if (next[f] !== prev) reparsed++;
    } catch {}
  }
  if (!noCache && (reparsed || Object.keys(old).length !== Object.keys(next).length)) {
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ aliasKey, files: next }));
    renameSync(tmp, file);
  }
  const merged = new Map<string, OtherRecord>();
  for (const e of Object.values(next)) for (const r of e.records) merged.set(r.key, r);
  const limits = Object.values(next).flatMap(e => e.limits).sort((a, b) => b.ts - a.ts);
  saveLatestLimits(limits[0]);
  return { records: [...merged.values()], limits, reparsed };
}

function saveLatestLimits(latest: LimitSample | undefined) {
  if (!latest) return;
  try {
    const file = path.join(dataDir(), 'codex-limits-latest.json');
    try { if (JSON.parse(readFileSync(file, 'utf8')).ts > latest.ts) return; } catch {}
    mkdirSync(dataDir(), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(latest));
    renameSync(tmp, file);
  } catch {} // summary failure must not break a command
}

/** Probe only visits the two most recent calendar-day directories. */
export async function refreshCodexLimits(now = Date.now()) {
  const base = path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex'), 'sessions');
  const files = new Set<string>();
  for (const ts of [now, now - 86400000]) {
    // Codex names day folders by local date, not UTC.
    const d = new Date(ts);
    const date = [String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')];
    for (const file of codexFiles(path.join(base, ...date))) files.add(file);
  }
  // Some clients store rollouts directly under sessions.
  try { for (const e of readdirSync(base, { withFileTypes: true })) {
    const file = path.join(base, e.name);
    if (e.isFile() && /^rollout-.*\.jsonl$/.test(e.name) && statSync(file).mtimeMs >= now - 2 * 86400000) files.add(file);
  } } catch {}
  const limits: LimitSample[] = [];
  for (const file of files) try { limits.push(...(await parseCodexFile(file)).limits); } catch {}
  saveLatestLimits(limits.sort((a, b) => b.ts - a.ts)[0]);
}
