import { existsSync } from 'node:fs';
import * as path from 'node:path';
import { attribute, UNATTRIBUTED, type Attributed, type Level } from './attribute.ts';
import { loadRecords } from './cache.ts';
import { loadConfig, saveConfig, type Config } from './config.ts';
import { buildCostIndex, resolveSamples, windowStatus, type WindowStatus } from './limits.ts';
import { defaultLogRoots, listLogFiles, type Usage, type UsageRecord } from './logs.ts';
import { analyzeProjects, discoverRoadmapRoots } from './analyze.ts';
import { dataDir } from './cache.ts';
import { buildReportData } from './report-data.ts';
import { openInBrowser, redact, serve, writeReport } from './report.ts';
import { initRoadmap, installSkill, uninstallSkill } from './setup.ts';
import { recordRun, selfUse } from './selfuse.ts';
import { installPromptHook, promptHookMain, uninstallPromptHook } from './hook.ts';
import { burnup, ROADMAP_FILE } from './history.ts';
import { costOf, loadPrices, normalizeModel, type PriceTable } from './prices.ts';
import { repoRootOfPath } from './repo.ts';
import { appendSample, installStatusline, readSamples, refreshStableCli, statuslineInstalled, statuslineMain, uninstallStatusline } from './statusline.ts';
import { recordCommand } from './sources/record.ts';
import { loadOther, otherItemCosts } from './sources/other.ts';
import { otherTokens, type OtherRecord, type LimitSample } from './sources/codex.ts';
import { installLiveHook, liveConsent, liveEnabled, liveHookMain, limitsProbe, uninstallLiveHook } from './live-limits.ts';
import { weeklyBudget, weeklyProjection } from './weekly.ts';
import { cachedHandoff } from './handoff.ts';

interface Args {
  cmd: string;
  positional: string[];
  since: number;
  until: number;
  by: 'repo' | 'day' | 'model';
  json: boolean;
  noCache: boolean;
  /** drop sessions with no entrypoint (run elsewhere, imported into this machine's logs) */
  localOnly: boolean;
  opts: Record<string, string>;
}

function parseDate(s: string): number {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(s);
  if (!m) throw new Error(`bad date: ${s} (use YYYY-MM-DD)`);
  return new Date(+m[1], +m[2] - 1, +m[3]).getTime(); // local midnight
}

function parseArgs(argv: string[]): Args {
  const a: Args = { cmd: 'usage', positional: [], since: 0, until: Infinity, by: 'repo', json: false, noCache: false, localOnly: false, opts: {} };
  let days = 30;
  const rest = [...argv];
  if (rest[0] && !rest[0].startsWith('-')) a.cmd = rest.shift()!;
  else if (rest[0] === '--help' || rest[0] === '-h') a.cmd = 'help';
  for (let i = 0; i < rest.length; i++) {
    const f = rest[i];
    const val = () => {
      const v = rest[++i];
      if (v === undefined) throw new Error(`${f} needs a value`);
      return v;
    };
    if (!f.startsWith('--')) a.positional.push(f);
    else if (f === '--since') a.since = parseDate(val());
    else if (f === '--until') a.until = parseDate(val()) + 86_400_000;
    else if (f === '--days') a.opts.days = String((days = Number(val())));
    else if (f === '--by') a.by = val() as Args['by'];
    else if (f === '--json') a.json = true;
    else if (f === '--no-cache') a.noCache = true;
    else if (f === '--local-only') a.localOnly = true;
    else if (f === '--items') a.opts.items = '1';
    else if (f === '--open') a.opts.open = '1';
    else if (['--blank', '--print', '--yes', '--live'].includes(f)) a.opts[f.slice(2)] = '1';
    else if (f === '--redact') a.opts.redact = '1';
    else if (f === '--out' || f === '--port') a.opts[f.slice(2)] = val();
    else if (f === '--provider') {
      const provider = val();
      if (!['claude', 'codex', 'agy', 'all'].includes(provider)) throw new Error('--provider must be claude|codex|agy|all');
      a.opts.provider = provider;
    }
    else if (['--billing', '--plan', '--fee', '--currency', '--rate', '--statusline', '--record-limits', '--live-limits', '--handoff-hint'].includes(f)) a.opts[f.slice(2)] = val();
    else throw new Error(`unknown option: ${f}`);
  }
  if (!a.since) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    a.since = d.getTime() - (days - 1) * 86_400_000;
  }
  return a;
}

type Totals = Omit<Usage, 'fast' | 'geoUS'> & { total: number; usd: number };
const zero = (): Totals => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite5m: 0, cacheWrite1h: 0, webSearch: 0, total: 0, usd: 0 });

function add(t: Totals, u: Usage, usd: number, w: number) {
  t.input += u.input * w;
  t.output += u.output * w;
  t.cacheRead += u.cacheRead * w;
  t.cacheWrite += u.cacheWrite * w;
  t.cacheWrite5m += u.cacheWrite5m * w;
  t.cacheWrite1h += u.cacheWrite1h * w;
  t.webSearch += u.webSearch * w;
  t.total += (u.input + u.output + u.cacheRead + u.cacheWrite) * w;
  t.usd += usd * w;
}

const localDay = (ts: number) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const localTime = (ts: number) => {
  const d = new Date(ts);
  return `${localDay(ts)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

function group(items: Attributed[], by: Args['by'], prices: PriceTable): Map<string, Totals> {
  const out = new Map<string, Totals>();
  for (const it of items) {
    const usd = costOf(prices, it.rec.model, it.rec.usage) ?? 0;
    const keys: [string, number][] =
      by === 'repo'
        ? it.shares.map((s) => [s.repo, s.weight])
        : [[by === 'day' ? localDay(it.rec.ts) : it.rec.model, 1]];
    for (const [k, w] of keys) {
      let t = out.get(k);
      if (!t) out.set(k, (t = zero()));
      add(t, it.rec.usage, usd, w);
    }
  }
  return out;
}

const fmt = (n: number) =>
  n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : `${Math.round(n)}`;

function money(usd: number, cfg: Config): string {
  const base = `$${usd >= 100 ? usd.toFixed(0) : usd.toFixed(2)}`;
  if (!cfg.currency || !cfg.ratePerUsd) return base;
  return `${base} (${Math.round(usd * cfg.ratePerUsd).toLocaleString()} ${cfg.currency})`;
}

// Terminal column width: CJK and Hangul take two cells.
const width = (s: string) => [...s].reduce((n, ch) => n + (/[ᄀ-ᅟ⺀-꓏가-힣豈-﫿＀-｠￠-￦]/.test(ch) ? 2 : 1), 0);
const pad = (s: string, w: number, left: boolean) => (left ? s + ' '.repeat(w - width(s)) : ' '.repeat(w - width(s)) + s);

function table(rows: string[][]) {
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => width(r[i]))));
  return rows.map((r) => r.map((c, i) => pad(c, w[i], i === 0)).join('  ')).join('\n');
}

async function loadAll(args: Args) {
  const roots = defaultLogRoots();
  const files = listLogFiles(roots);
  const tty = process.stderr.isTTY;
  const res = await loadRecords(files, {
    noCache: args.noCache,
    onProgress: tty ? (d, t) => d % 25 === 0 && process.stderr.write(`\rreading logs ${d}/${t}`) : undefined,
  });
  if (tty) process.stderr.write('\r\x1b[K');
  return { roots, res };
}

function unpricedModels(records: UsageRecord[], prices: PriceTable): string[] {
  return [...new Set(records.filter((r) => costOf(prices, r.model, r.usage) === null).map((r) => normalizeModel(r.model)))];
}

function cmdDoctor(roots: string[], res: Awaited<ReturnType<typeof loadRecords>>, inRange: UsageRecord[], prices: PriceTable) {
  const items = attribute(inRange);
  const levels: Record<Level, number> = { direct: 0, turn: 0, agent: 0, session: 0, cwd: 0, none: 0 };
  const levelTokens = { ...levels };
  for (const it of items) {
    levels[it.level]++;
    levelTokens[it.level] += it.rec.usage.input + it.rec.usage.output + it.rec.usage.cacheRead + it.rec.usage.cacheWrite;
  }
  const count = (key: (r: UsageRecord) => string) => {
    const m = new Map<string, number>();
    for (const r of inRange) m.set(key(r), (m.get(key(r)) ?? 0) + 1);
    return Object.fromEntries([...m].sort((a, b) => b[1] - a[1]).slice(0, 8));
  };
  const allTok = Object.values(levelTokens).reduce((a, b) => a + b, 0) || 1;
  console.log(
    JSON.stringify(
      {
        logRoots: roots,
        files: res.files,
        reparsed: res.reparsed,
        lines: res.lines,
        unreadableLines: res.badJson,
        assistantLinesWithoutUsage: res.noUsage,
        responses: res.records.length,
        duplicatesAcrossFiles: res.duplicatesAcrossFiles,
        inRange: inRange.length,
        attribution: Object.fromEntries(
          (Object.keys(levels) as Level[]).map((l) => [l, { responses: levels[l], tokenShare: `${((levelTokens[l] / allTok) * 100).toFixed(1)}%` }]),
        ),
        entrypoints: count((r) => r.entrypoint ?? '(imported)'),
        claudeCodeVersions: count((r) => r.version ?? '?'),
        prices: { source: prices.source, checked: prices.checked, unpricedModels: unpricedModels(inRange, prices) },
        calibrationSamples: readSamples().length,
        selfUse: selfUse(),
      },
      null,
      2,
    ),
  );
}

function cmdUsage(args: Args, inRange: UsageRecord[], prices: PriceTable, cfg: Config, other: OtherRecord[]) {
  if (args.opts.provider && args.opts.provider !== 'claude') return cmdOtherUsage(args, inRange, prices, other);
  const g = [...group(attribute(inRange), args.by, prices)].sort((a, b) => (args.by === 'day' ? a[0].localeCompare(b[0]) : b[1].usd - a[1].usd));
  if (args.json) {
    const round = (t: Totals) => Object.fromEntries(Object.entries(t).map(([f, v]) => [f, f === 'usd' ? Math.round(v * 100) / 100 : Math.round(v)]));
    console.log(JSON.stringify(Object.fromEntries(g.map(([k, t]) => [k, round(t)])), null, 2));
    return;
  }
  const grandTok = g.reduce((s, [, t]) => s + t.total, 0) || 1;
  const grandUsd = g.reduce((s, [, t]) => s + t.usd, 0);
  const label = (k: string) => (args.by === 'repo' && k !== UNATTRIBUTED ? path.basename(k) : k);
  const rows = [[args.by, 'input', 'output', 'cache write', 'cache read', 'total', 'tok %', 'API $']];
  for (const [k, t] of g)
    rows.push([label(k), fmt(t.input), fmt(t.output), fmt(t.cacheWrite), fmt(t.cacheRead), fmt(t.total), ((t.total / grandTok) * 100).toFixed(1), `$${t.usd.toFixed(2)}`]);
  console.log(`${localDay(args.since)} .. ${args.until === Infinity ? 'now' : localDay(args.until - 1)}  (${inRange.length} responses)\n`);
  console.log(table(rows));
  console.log(`\nAPI-equivalent total: ${money(grandUsd, cfg)}`);
  if (cfg.billing === 'subscription' && cfg.monthlyFeeUsd) {
    const days = (Math.min(Date.now(), args.until) - args.since) / 86_400_000;
    const fee = (cfg.monthlyFeeUsd * days) / 30;
    console.log(`Subscription fee for this period: ~${money(fee, cfg)} → you used ${(grandUsd / fee).toFixed(1)}× its API value`);
  }
  const missing = unpricedModels(inRange, prices);
  if (missing.length) console.log(`No price for: ${missing.join(', ')} (excluded from $; add them in ~/.scopeburn/prices.override.json)`);
  console.log(`Prices: ${prices.source} (checked ${prices.checked})`);
  if (!cfg.billing) console.log('Tip: tell scopeburn how you pay — `scopeburn config --billing subscription --plan max5 --fee 100` or `--billing api`.');
  const summaries = (['codex', 'agy'] as const).flatMap(p => {
    const n = other.filter(r => r.provider === p).reduce((s, r) => s + otherTokens(r.usage), 0);
    return n ? [`${p} ${fmt(n)} tok`] : [];
  });
  if (summaries.length) console.log(`Other AIs (not priced): ${summaries.join(', ')} — scopeburn usage --provider all`);
}

function cmdOtherUsage(args: Args, claude: UsageRecord[], prices: PriceTable, other: OtherRecord[]) {
  type Row = { provider: string; group: string; input: number; cachedInput: number; cacheWrite: number; output: number; reasoning: number; total: number; usd: number | null };
  const rows = new Map<string, Row>();
  const get = (provider: string, key: string) => {
    const id = `${provider}:${key}`;
    let row = rows.get(id);
    if (!row) rows.set(id, row = { provider, group: key, input: 0, cachedInput: 0, cacheWrite: 0, output: 0, reasoning: 0, total: 0, usd: provider === 'claude' ? 0 : null });
    return row;
  };
  if (args.opts.provider === 'all') for (const [key, t] of group(attribute(claude), args.by, prices)) {
    Object.assign(get('claude', key), { input: t.input, cachedInput: t.cacheRead, cacheWrite: t.cacheWrite, output: t.output, total: t.total, usd: t.usd });
  }
  for (const r of other) {
    if (args.opts.provider !== 'all' && args.opts.provider !== r.provider) continue;
    const key = args.by === 'repo' ? r.repo ?? UNATTRIBUTED : args.by === 'day' ? localDay(r.ts) : r.model;
    const row = get(r.provider, key);
    for (const k of ['input', 'cachedInput', 'cacheWrite', 'output', 'reasoning'] as const) row[k] += r.usage[k];
    row.total += otherTokens(r.usage);
  }
  const sorted = [...rows.values()].sort((a, b) => args.by === 'day' ? a.group.localeCompare(b.group) : b.total - a.total);
  if (args.json) return console.log(JSON.stringify(sorted, null, 2));
  console.log(table([['provider', args.by, 'input', 'cached input', 'cache write', 'output', 'reasoning', 'total', 'API $'],
    ...sorted.map(r => [r.provider, args.by === 'repo' ? path.basename(r.group) : r.group, fmt(r.input), fmt(r.cachedInput), fmt(r.cacheWrite), fmt(r.output), fmt(r.reasoning), fmt(r.total), r.usd === null ? '—' : `$${r.usd.toFixed(2)}`])]));
}

function describeOtherLimits(samples: LimitSample[]) {
  const sample = samples[0];
  if (!sample) return;
  for (const name of ['primary', 'secondary'] as const) {
    const w = sample[name];
    if (!w) continue;
    console.log(`Codex ${name}: ${w.usedPercent}% used · ${w.windowMinutes == null ? '—' : w.windowMinutes % 1440 === 0 ? `${w.windowMinutes / 1440}d` : w.windowMinutes % 60 === 0 ? `${w.windowMinutes / 60}h` : `${w.windowMinutes}m`} window · reset ${w.resetsAt === null ? '—' : localTime(w.resetsAt)}${w.resetsAt !== null && w.resetsAt <= Date.now() ? ' (expired)' : ''}`);
  }
}

function describeWindow(name: string, w: WindowStatus | null, cfg: Config, now: number) {
  if (!w) {
    console.log(`${name}: no active window${name === 'Weekly' ? ' (needs a status line sample to know the reset time)' : ''}`);
    return;
  }
  const left = Math.max(0, w.end - now);
  const mins = Math.round(left / 60_000);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  console.log(`${name} window ${localTime(w.start)} → ${localTime(w.end)}${w.exact ? '' : ' (rebuilt from activity, approximate)'}`);
  console.log(`  resets in ${h}h ${m}m`);
  console.log(`  spent here (this machine, API-equivalent): ${money(w.spent, cfg)}`);
  if (w.reportedPct != null) console.log(`  Claude Code reports ${w.reportedPct.toFixed(0)}% used (as of ${localTime(w.reportedAt!)})`);
  if (w.cap) {
    const c = w.cap;
    console.log(`  estimated cap ≈ ${money(c.median, cfg)} (range ${money(c.min, cfg)}–${money(c.max, cfg)}, ${c.samples} samples)`);
    if (c.samples >= 3 && c.max > c.min * 1.5) console.log('  wide range: usage outside this machine (web app, other PCs) may be mixed in');
  } else console.log('  cap: needs calibration (install the status line, or run `scopeburn calibrate <5h%> [7d%]`)');
  console.log(`  burn rate (last 45 min): ${money(w.burnPerHour, cfg)}/h`);
  if (w.hitsCapAt) console.log(`  at this rate you hit the cap around ${localTime(w.hitsCapAt)}`);
  else if (w.cap && w.burnPerHour > 0) console.log('  at this rate you stay under the cap until the reset');
}

const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`;

/** One-line item label: markdown emphasis/code stripped, long titles cut. */
function itemLabel(key: string, title: string): string {
  const t = title.replace(/\*+|`+/g, '').replace(/\s+/g, ' ').trim();
  const short = t.length > 60 ? `${t.slice(0, 57)}…` : t;
  return key.startsWith('~') ? short : `{${key}} ${short}`;
}

function cmdRoadmap(args: Args, records: UsageRecord[], prices: PriceTable, cfg: Config, other: OtherRecord[]) {
  // Projects: the paths given, else every project seen in the logs (plus cwd) that has a ROADMAP.md.
  const roots = args.positional.length
    ? args.positional.map((p) => repoRootOfPath(path.resolve(p)) ?? path.resolve(p))
    : [...new Set([...discoverRoadmapRoots(records), ...other.flatMap(r => r.repo && existsSync(path.join(r.repo, ROADMAP_FILE)) ? [r.repo] : [])])];
  if (!roots.length) {
    console.log(`No ${ROADMAP_FILE} found. Run \`scopeburn init\` in a project, or pass a path: scopeburn roadmap <repo>`);
    return;
  }
  const projects = analyzeProjects(roots, records, prices);
  const ix = buildCostIndex(records, prices);
  const samples = resolveSamples(ix, readSamples());
  const cap5h = windowStatus(ix, samples, 'five')?.cap?.median ?? null;
  const weekly = weeklyBudget(ix, samples);
  const rough = weekly && weekly.capSamples < 3 ? ` (rough: ${weekly.capSamples} samples)` : '';

  const out: Record<string, unknown> = { _weekly: weekly };
  for (const { root, snaps, sum, tl, costs, proj, lastActive: last } of projects) {
    const ai = otherItemCosts(root, other, tl);
    const aiTokens = (key: string) => ({ claude: costs.byItem.get(key)?.tokens ?? 0, codex: ai.codex.byItem.get(key)?.tokens ?? 0, agy: ai.agy.byItem.get(key)?.tokens ?? 0 });
    const pts = burnup(snaps);
    const weeklyProj = weeklyProjection(tl, proj, weekly);
    if (args.json) {
      out[root] = {
        summary: sum,
        burnup: pts,
        lastActivity: last,
        costs: { byItem: Object.fromEntries(costs.byItem), outside: costs.outside, total: costs.total, taggedCommits: costs.taggedCommits,
          byItemWeekPct: weekly ? Object.fromEntries([...costs.byItem].map(([key, s]) => [key, s.usd / weekly.capUsd * 100])) : {} },
        projection: weeklyProj,
        aiTokens: Object.fromEntries(tl.map(t => [t.item.key, aiTokens(t.item.key)])),
      };
      continue;
    }
    const n = sum.now;
    const pct = n.scope ? Math.round((n.done / n.scope) * 100) : 0;
    console.log(`${path.basename(root)}  (stage: ${sum.stage ?? 'unset'}, ${snaps.length} snapshots)`);
    console.log(`  scope ${n.scope} pts · done ${n.done} (${pct}%) · cut ${n.cut} · ${n.openItems} open items`);
    if (sum.growthRatio != null)
      console.log(`  last 14 days: scope +${sum.scopeAdded14d}, done +${sum.done14d} → growth ${sum.growthRatio.toFixed(2)}${sum.growthRatio > 1 ? '  ⚠ scope is growing faster than work gets done' : ''}`);
    else if (sum.scopeAdded14d > 0) console.log(`  last 14 days: scope +${sum.scopeAdded14d}, nothing finished`);
    if (sum.medianLeadDays != null) console.log(`  median decided → done: ${days(sum.medianLeadDays)}`);
    const mix = sum.doneMix;
    if (mix.planned + mix.reactive > 0) {
      const share = Math.round((mix.reactive / (mix.planned + mix.reactive)) * 100);
      console.log(`  done in last ${mix.windowDays} days: ${mix.planned + mix.reactive} pts — ${100 - share}% planned ahead, ${share}% picked up within a day of being added`);
    }
    console.log(`  remaining: ${n.scope - n.done} pts`);
    const idle = last ? Math.floor((Date.now() - last) / 86_400_000) : null;
    for (const t of sum.inProgress)
      console.log(`  in progress: ${itemLabel(t.item.key, t.item.title)} — since ${t.start}${idle != null && idle >= 7 ? `, no Claude activity in this project for ${days(idle)}` : ''}`);
    for (const t of sum.paused) console.log(`  paused: ${itemLabel(t.item.key, t.item.title)} — since ${t.item.paused}`);
    for (const t of sum.waiting.slice(0, 5)) console.log(`  waiting: ${itemLabel(t.item.key, t.item.title)} — decided ${t.ageDays ? `${days(t.ageDays)} ago` : 'today'}`);
    if (sum.waiting.length > 5) console.log(`  … ${sum.waiting.length - 5} more waiting`);

    // Cost
    if (costs.total.usd > 0) {
      const inRoadmap = costs.total.usd - costs.outside.usd;
      console.log(
        `  Claude spend: ${money(costs.total.usd, cfg)} total · ${Math.round((inRoadmap / costs.total.usd) * 100)}% on roadmap items` +
          (costs.taggedCommits ? ` (${costs.taggedCommits} commits tagged with {ID})` : ''),
      );
      const top = [...costs.byItem].sort((a, b) => b[1].usd - a[1].usd).slice(0, args.opts.items ? 1000 : 5);
      const titles = new Map(tl.map((t) => [t.item.key, t.item.title]));
      if (!args.opts.items) for (const [k, s] of top) console.log(`    ${money(s.usd, cfg).padStart(8)}  ${itemLabel(k, titles.get(k) ?? '')}`);
    }
    if (args.opts.items) for (const t of tl) {
      const tok = aiTokens(t.item.key), total = tok.claude + tok.codex + tok.agy;
      const bar = Object.entries(tok).filter(([, n]) => n > 0).map(([p, n]) => `${p} ${'█'.repeat(total ? Math.round(n / total * 20) : 0)} ${total ? (n / total * 100).toFixed(1) : '0'}% (${fmt(n)})`).join(' · ');
      const usd = costs.byItem.get(t.item.key)?.usd ?? 0;
      console.log(`    ${money(usd, cfg).padStart(8)}${weekly ? ` ≈ ${(usd / weekly.capUsd * 100).toFixed(1)}% wk${rough}` : ''}  ${itemLabel(t.item.key, t.item.title)}  ${bar}`);
    }
    if (proj && proj.remainingPoints > 0) {
      const basis = proj.basis === 'project' ? `this project's ${proj.basedOnItems} finished items` : 'finished items across all projects';
      let line = `  to finish ${proj.remainingPoints} open pts: ≈ ${money(proj.usd, cfg)} API-equivalent (${money(proj.usdPerPoint, cfg)}/pt, median of ${basis})`;
      if (cap5h) line += ` ≈ ${(proj.usd / cap5h).toFixed(1)} five-hour windows`;
      if (weeklyProj?.weekPct !== undefined) line += ` ≈ ${weeklyProj.weekPct.toFixed(1)}% of a weekly limit${rough}`;
      console.log(line);
    } else if (!proj && n.openItems) console.log('  to finish: not enough finished items with recorded spend yet (needs 5)');

    if (weekly && weeklyProj && weekly.remainingPct !== null) {
      const open = tl.filter(t => t.item.status === 'open').sort((a, b) => Number(!!b.start) - Number(!!a.start));
      const fits = new Set(weeklyProj.fitsThisWeek);
      const label = (t: typeof open[number]) => `{${t.item.key}} ~${t.item.size}`;
      const fitText = open.filter(t => fits.has(t.item.key)).map(label).join(', ') || (open.length
        ? `none (first open item ≈ ${(open[0].item.points * weeklyProj.usdPerPoint / weekly.capUsd * 100).toFixed(1)}% of a week)` : 'none');
      const reset = weekly.resetsAt ? new Date(weekly.resetsAt).toLocaleString('en-US', { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : 'unknown';
      console.log(`  this week: ≈ ${weekly.remainingPct.toFixed(1)}% left (resets ${reset}) — fits: ${fitText}; next week: ${open.filter(t => !fits.has(t.item.key)).map(label).join(', ') || 'none'}${rough}`);
    }
    const noId = sum.warnings.filter((w) => w.includes('no {ID}')).length;
    if (noId) console.log(`  note: ${noId} items have no {ID}; their history is tracked by title, so renaming one breaks its timeline`);
    for (const w of sum.warnings.filter((w) => !w.includes('no {ID}')).slice(0, 3)) console.log(`  note: ${w}`);
    console.log(`  burn-up: ${pts.slice(-8).map((p) => `${p.date.slice(5)} ${p.done}/${p.scope}`).join('  ')}`);
    console.log('');
  }
  if (args.json) console.log(JSON.stringify(out, null, 2));
  else if (!weekly) console.log('weekly figures appear once limit samples have a reset time (status line, or scopeburn config --live-limits on)');
  else if (projects.length > 1) {
    const total = projects.reduce((s, p) => s + (p.proj?.usd ?? 0), 0) / weekly.capUsd * 100;
    console.log(`all projects: open work ≈ ${total.toFixed(1)}% of a weekly limit${projects.some(p => !p.proj && p.sum.now.openItems) ? ' (known projections only)' : ''}; this week ${weekly.remainingPct === null ? 'unknown' : `≈ ${weekly.remainingPct.toFixed(1)}% left`}${rough} (fits are per project; they share the same weekly limit)`);
  }
}

const HELP = `scopeburn: roadmap burn-up meets Claude Code spend (all local, no network)

  usage      [--days N | --since D --until D] [--by repo|day|model] [--local-only] [--json]
             [--provider claude|codex|agy|all]  default: claude; other AIs are not priced
  record     -- <command...>                   run a command and save numeric token usage
  roadmap    [repo...] [--items] [--json]        burn-up, waiting items, spend per item, cost to finish
  limits     [--local-only] [--json] [--live]    5-hour / weekly windows, cap estimate, time to cap
  report     [--out file] [--open] [--redact]    interactive dashboard (one HTML file)
  serve      [--port 4719] [--open] [--redact]   live dashboard on localhost
  init       [repo] [--days 90] [--print] [--blank]  draft a ROADMAP.md from git history and doc to-dos
  calibrate  <5h%> [weekly%]                     record what /usage shows
  config     [--billing subscription|api] [--plan P] [--fee USD] [--currency C --rate R]
             [--statusline on|off]  install or remove the status line that records 5h/weekly % (Pro/Max)
             [--record-limits on|off]  keep the status line but stop or resume recording
             [--live-limits on|off] [--yes]  opt in to background CLI quota checks (uses quota)
             [--handoff-hint on|off]  suggest handing implementation to Codex when it has room
  statusline install|uninstall                   same as config --statusline on|off
  skill      install|uninstall                   install the /scopeburn Claude Code skill
  hook       install|uninstall                   remind Claude to update ROADMAP.md when you plan, design or decide
  doctor                                         parser and attribution diagnostics`;

async function main() {
  const raw = process.argv.slice(2);
  if (raw[0] === 'record') {
    if (raw[1] !== '--') throw new Error('usage: scopeburn record -- <command...>');
    process.exitCode = await recordCommand(raw.slice(2));
    return;
  }
  // Handle silent background entry points before telemetry, settings refresh or argument errors.
  if (raw[0] === 'hook' && raw[1] === 'live') return liveHookMain();
  if (raw[0] === 'limits-probe') return limitsProbe();
  const args = parseArgs(process.argv.slice(2));
  // The status line and the prompt hook fire on their own; they aren't someone choosing to use scopeburn.
  if (args.cmd !== 'statusline' && args.cmd !== 'hook' && args.cmd !== 'help') recordRun(args.cmd);
  // Keep the status line's stable copy on the version that just ran (npx @latest, plugin or a local build).
  if (args.cmd !== 'statusline' && args.cmd !== 'hook') refreshStableCli();
  if (args.cmd === 'hook') {
    const sub = args.positional[0];
    if (sub === 'prompt') return promptHookMain();
    if (sub === 'install') return console.log(`scopeburn prompt hook ${installPromptHook()}`);
    if (sub === 'uninstall') return console.log(uninstallPromptHook());
    throw new Error('usage: scopeburn hook install|uninstall');
  }

  if (args.cmd === 'statusline') {
    const sub = args.positional[0];
    if (sub === 'install') return console.log(`scopeburn status line ${installStatusline()}`);
    if (sub === 'uninstall') return console.log(uninstallStatusline());
    return statuslineMain();
  }

  if (args.cmd === 'init') return console.log(initRoadmap(args.positional[0] ?? '.', { blank: !!args.opts.blank, print: !!args.opts.print, days: args.opts.days ? Number(args.opts.days) : undefined }));
  if (args.cmd === 'skill') {
    const sub = args.positional[0];
    if (sub === 'install') return console.log(installSkill());
    if (sub === 'uninstall') return console.log(uninstallSkill());
    throw new Error('usage: scopeburn skill install|uninstall');
  }
  if (args.cmd === 'help' || args.cmd === '--help') return console.log(HELP);

  const cfg = loadConfig();
  if (args.cmd === 'config') {
    const o = args.opts;
    if (o.billing) {
      if (o.billing !== 'subscription' && o.billing !== 'api') throw new Error('--billing must be subscription or api');
      cfg.billing = o.billing;
    }
    if (o.plan) cfg.plan = o.plan;
    if (o.fee) cfg.monthlyFeeUsd = Number(o.fee);
    if (o.currency) cfg.currency = o.currency;
    if (o.rate) cfg.ratePerUsd = Number(o.rate);
    const onOff = (flag: string, v: string) => {
      if (v !== 'on' && v !== 'off') throw new Error(`--${flag} must be on or off`);
      return v === 'on';
    };
    if (o['record-limits']) cfg.recordLimits = onOff('record-limits', o['record-limits']);
    if (o['handoff-hint']) cfg.handoffHint = onOff('handoff-hint', o['handoff-hint']);
    const sl = o.statusline;
    if (sl) onOff('statusline', sl);
    const live = o['live-limits'];
    if (live) {
      const enabled = onOff('live-limits', live);
      if (enabled && !await liveConsent(!!o.yes)) { process.exitCode = 1; return; }
      if (enabled) {
        installLiveHook();
        cfg.liveLimits = true;
        cfg.liveLimitsConsent = { at: new Date().toISOString(), version: 1 };
      } else {
        // Revoke permission before editing settings, even if that edit fails.
        cfg.liveLimits = false;
        cfg.liveLimitsConsent = null;
        saveConfig(cfg);
        uninstallLiveHook();
      }
    }
    const rest = Object.keys(o).filter((k) => k !== 'statusline');
    if (rest.length) saveConfig(cfg);
    // install/uninstall edit Claude Code's settings.json and keep their own fields in config.json
    if (sl === 'on') console.error(`scopeburn status line ${installStatusline()}`);
    if (sl === 'off') console.error(uninstallStatusline());
    const current = loadConfig();
    return console.log(JSON.stringify({ ...current, liveLimits: liveEnabled() ? 'on' : 'off', statusline: statuslineInstalled() ? 'on' : 'off' }, null, 2));
  }

  if (args.cmd === 'calibrate') {
    const [five, week] = args.positional.map(Number);
    if (!Number.isFinite(five)) throw new Error('usage: scopeburn calibrate <5h%> [7d%]');
    // Manual samples carry no reset time; they need one to be paired with a window, see limits.ts.
    appendSample({ ts: Date.now(), session: null, five: { pct: five, resetsAt: null }, week: Number.isFinite(week) ? { pct: week, resetsAt: null } : null, source: 'manual' });
    return console.log('calibration sample recorded');
  }

  if (args.cmd === 'limits' && args.opts.live) {
    if (liveEnabled()) await limitsProbe();
    else console.error('Live limits are off. Enable with: scopeburn config --live-limits on');
  }
  const prices = loadPrices();
  const { roots, res } = await loadAll(args);
  const other = ['usage', 'roadmap', 'report', 'limits'].includes(args.cmd) ? await loadOther(args.noCache) : { records: [], limits: [] };
  const otherInRange = other.records.filter(r => r.ts >= args.since && r.ts < args.until);
  const inRange = res.records.filter((r) => r.ts >= args.since && r.ts < args.until && (!args.localOnly || r.entrypoint));

  if (args.cmd === 'doctor') return cmdDoctor(roots, res, inRange, prices);
  if (args.cmd === 'usage') return cmdUsage(args, inRange, prices, cfg, otherInRange);
  if (args.cmd === 'roadmap') return cmdRoadmap(args, res.records, prices, cfg, other.records);
  if (args.cmd === 'report') {
    let data = buildReportData(res.records, prices, cfg, other.records, other.limits);
    if (args.opts.redact) data = redact(data);
    const out = path.resolve(args.opts.out ?? path.join(dataDir(), 'report.html'));
    writeReport(out, data);
    console.log(`dashboard written to ${out}`);
    if (args.opts.open) openInBrowser(out);
    return;
  }
  if (args.cmd === 'serve') {
    const port = Number(args.opts.port ?? 4719);
    const url = await serve(async () => {
      const { res: fresh } = await loadAll({ ...args, noCache: false });
      const freshOther = await loadOther();
      const d = buildReportData(fresh.records, loadPrices(), loadConfig(), freshOther.records, freshOther.limits);
      return args.opts.redact ? redact(d) : d;
    }, port);
    console.log(`scopeburn dashboard: ${url}  (localhost only, refreshes every minute; Ctrl+C to stop)`);
    if (args.opts.open) openInBrowser(url);
    await new Promise(() => {});
  }
  if (args.cmd === 'limits') {
    // Limits are per account, so imported sessions count unless --local-only.
    const all = args.localOnly ? res.records.filter((r) => r.entrypoint) : res.records;
    const ix = buildCostIndex(all, prices);
    const samples = resolveSamples(ix, readSamples());
    const now = Date.now();
    const five = windowStatus(ix, samples, 'five', now);
    const week = windowStatus(ix, samples, 'week', now);
    if (args.json) return console.log(JSON.stringify({ five, week, samples: samples.length, otherLimits: other.limits[0] ?? null }, null, 2));
    describeWindow('5-hour', five, cfg, now);
    console.log('');
    describeWindow('Weekly', week, cfg, now);
    describeOtherLimits(other.limits);
    const hint = cachedHandoff();
    if (hint) console.log(hint.line);
    if (!samples.length) console.log('\nNo calibration samples yet. `scopeburn statusline install` records them automatically (Pro/Max).');
    return;
  }
  throw new Error(`unknown command: ${args.cmd}`);
}

main().catch((e) => {
  console.error(`scopeburn: ${e instanceof Error ? e.message : e}`);
  process.exit(1);
});
