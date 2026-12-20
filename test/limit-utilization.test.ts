import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, test } from 'node:test';
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { handoffHint } from '../src/handoff.ts';
import { weeklyBudget, weeklyProjection } from '../src/weekly.ts';
import { timelines } from '../src/history.ts';
import { parseRoadmap } from '../src/roadmap.ts';
import { bundledVersion, newerVersion, type Sample } from '../src/statusline.ts';
import type { LimitSample } from '../src/sources/codex.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const tmp = mkdtempSync(path.join(os.tmpdir(), 'scopeburn-utilization-'));
after(() => {
  assert.ok(path.resolve(tmp).startsWith(path.resolve(os.tmpdir()) + path.sep));
  rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
const cli = path.join(tmp, 'scopeburn.mjs');
buildSync({ entryPoints: [path.join(root, 'src/cli.ts')], bundle: true, platform: 'node', format: 'esm', target: 'node18', loader: { '.html': 'text', '.md': 'text' }, outfile: cli });
const now = Date.now();
const claude = (pct = 80): Sample => ({ ts: now, session: null, source: 'probe', five: { pct, resetsAt: now + 3600000 }, week: null });
const codex = (): LimitSample => ({ provider: 'codex', ts: now, primary: { usedPercent: 20, windowMinutes: 300, resetsAt: now + 3600000 }, secondary: { usedPercent: 12, windowMinutes: 10080, resetsAt: now + 86400000 } });

function fixture() {
  const dir = mkdtempSync(path.join(tmp, 'case-'));
  const home = path.join(dir, 'data'), settings = path.join(dir, 'claude'), cx = path.join(dir, 'codex');
  for (const p of [home, settings, cx, path.join(dir, '.git')]) mkdirSync(p, { recursive: true });
  const env = { ...process.env, SCOPEBURN_HOME: home, CLAUDE_CONFIG_DIR: settings, CODEX_HOME: cx, SCOPEBURN_PROBE: undefined, PATH: '', GIT_CONFIG_GLOBAL: path.join(dir, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  writeFileSync(env.GIT_CONFIG_GLOBAL, '');
  const run = (args: string[], input = '{}') => {
    const r = spawnSync(process.execPath, [cli, ...args], { env, cwd: dir, input, encoding: 'utf8', timeout: 15000 });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const hints = () => {
    writeFileSync(path.join(home, 'calibration.jsonl'), JSON.stringify(claude()) + '\n');
    writeFileSync(path.join(home, 'codex-limits-latest.json'), JSON.stringify(codex()));
  };
  return { dir, home, settings, cx, env, run, hints };
}

test('weekly fits use a prefix, started items first, and stop when the first item exceeds budget', () => {
  const roadmap = parseRoadmap('- [ ] {a} A ~S\n- [ ] {b} B ~M @start(2026-12-01)\n- [ ] {c} C ~S\n');
  const tl = timelines([{ ts: now, source: 'working-tree', commit: null, roadmap }]);
  const proj = { remainingPoints: 4, usdPerPoint: 10, basis: 'project' as const, basedOnItems: 5, usd: 40 };
  const week = { capUsd: 100, capSamples: 2, remainingPct: 30, resetsAt: now + 3600000 };
  assert.deepEqual(weeklyProjection(tl, proj, week)?.fitsThisWeek, ['b', 'a']);
  assert.equal(weeklyProjection(tl, proj, week)?.weekPct, 40);
  assert.deepEqual(weeklyProjection(tl, proj, { ...week, remainingPct: 10 })?.fitsThisWeek, []);
  assert.equal(weeklyBudget({ ts: [], cum: [0] }, []), null);
  const ix = { ts: [now - 1000], cum: [0, 10] };
  const sample = { ...claude(), week: { pct: 40, resetsAt: now + 86400000 } };
  assert.deepEqual(weeklyBudget(ix, [sample], now), { capUsd: 25, capSamples: 1, remainingPct: 60, resetsAt: sample.week.resetsAt });
  assert.equal(weeklyBudget(ix, [sample], now + 2 * 86400000)?.remainingPct, null);
});

test('handoff boundaries, freshness, resets, weekly threshold and config opt-out', () => {
  const hint = (s: Sample, c = codex(), enabled = true) => handoffHint([s], c, enabled, now);
  assert.equal(hint(claude(79)), null);
  assert.ok(hint(claude(80)));
  assert.ok(hint({ ...claude(), ts: now - 60 * 60000 }));
  assert.equal(hint({ ...claude(), ts: now - 61 * 60000 }), null);
  assert.equal(hint(claude(), { ...codex(), primary: { ...codex().primary!, usedPercent: 50 } }), null);
  assert.equal(hint(claude(), { ...codex(), secondary: { ...codex().secondary!, usedPercent: 80 } }), null);
  assert.equal(hint(claude(), { ...codex(), ts: now - 7 * 3600000 }), null);
  assert.ok(hint(claude(), { ...codex(), ts: now - 6 * 3600000 }));
  assert.equal(hint(claude(), codex(), false), null);
  assert.equal(hint({ ...claude(), five: { pct: 85, resetsAt: now } }), null);
  assert.equal(hint(claude(), { ...codex(), primary: { ...codex().primary!, resetsAt: now } }), null);
  assert.ok(hint(claude(), { ...codex(), primary: { ...codex().primary!, resetsAt: null }, secondary: null }));
  assert.equal(hint({ ...claude(10), week: { pct: 89, resetsAt: now + 1 } }), null);
  assert.ok(hint({ ...claude(10), week: { pct: 90, resetsAt: now + 1 } }));
  assert.equal(handoffHint([claude(90), { ...claude(20), ts: now + 1 }], codex(), true, now + 1), null);
  assert.equal(hint(claude(), { ...codex(), primary: null }), null);
});

test('prompt and live hooks deduplicate, retain roadmap context and check during live throttle', async () => {
  const f = fixture();
  f.hints();
  writeFileSync(path.join(f.home, 'config.json'), JSON.stringify({ liveLimits: true, liveLimitsConsent: { version: 1 } }));
  writeFileSync(path.join(f.home, 'live-limits-state.json'), JSON.stringify({ lastAttempt: Date.now() }));
  writeFileSync(path.join(f.dir, 'ROADMAP.md'), '- [ ] {a} Synthetic ~S\n');
  const prompt = JSON.stringify({ prompt: 'plan', cwd: f.dir });
  const outputs = await Promise.all(['prompt', 'live'].map(sub => new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'hook', sub], { cwd: f.dir, env: f.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', c => out += c);
    child.stderr.on('data', c => err += c);
    child.on('error', reject);
    child.on('close', code => code === 0 && !err ? resolve(out) : reject(new Error(err)));
    child.stdin.end(prompt);
  })));
  assert.equal(outputs.filter(o => o.includes('If the user collaborates with Codex')).length, 1);
  assert.match(JSON.parse(outputs[0]).hookSpecificOutput.additionalContext, /Roadmaps here/);
  assert.equal(f.run(['hook', 'live']), '');
  assert.ok(!f.run(['hook', 'prompt'], prompt).includes('If the user collaborates with Codex'));
  // A new band can notify, and old flags are removed.
  const flag = path.join(f.home, 'handoff', '1-80.flag');
  writeFileSync(flag, '');
  const old = new Date(now - 2 * 86400000);
  utimesSync(flag, old, old);
  writeFileSync(path.join(f.home, 'calibration.jsonl'), JSON.stringify(claude(90)) + '\n');
  assert.match(f.run(['hook', 'live']), /Claude 5-hour limit at 90%/);
  assert.ok(!readdirSync(path.dirname(flag)).includes('1-80.flag'));
});

test('hooks swallow malformed summaries, read a bounded tail, and honor handoff config', () => {
  const f = fixture();
  f.hints();
  writeFileSync(path.join(f.home, 'calibration.jsonl'), 'invalid\n'.repeat(20000) + JSON.stringify(claude()) + '\n');
  assert.match(f.run(['hook', 'live']), /Codex/);
  assert.equal(JSON.parse(f.run(['config', '--handoff-hint', 'off'])).handoffHint, false);
  writeFileSync(path.join(f.home, 'calibration.jsonl'), JSON.stringify(claude(95)) + '\n');
  assert.equal(f.run(['hook', 'live']), '');
  f.run(['config', '--handoff-hint', 'on']);
  writeFileSync(path.join(f.home, 'codex-limits-latest.json'), 'broken');
  assert.equal(f.run(['hook', 'live']), '');
});

test('stable bundle versions compare numerically and never downgrade or overwrite unreadable versions', () => {
  const current = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  assert.equal(bundledVersion(readFileSync(cli, 'utf8')), current);
  assert.ok(newerVersion('0.10.0', '0.9.0'));
  assert.ok(newerVersion('1.0.0', '1.0.0-rc.2'));
  assert.ok(newerVersion('1.0.0-rc.10', '1.0.0-rc.2'));
  assert.equal(newerVersion('1.0.0-rc.2', '1.0.0'), false);
  for (const installed of ['0.0.1', current, '99.0.0', 'bad', null]) {
    const f = fixture();
    const stable = path.join(f.home, 'bin', 'scopeburn.js');
    mkdirSync(path.dirname(stable));
    const original = installed === null ? 'unreadable version' : `var package_default = { name: "scopeburn", version: "${installed}" };`;
    writeFileSync(stable, original);
    writeFileSync(path.join(f.settings, 'settings.json'), JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ command: `node "${stable}" hook live` }] }] } }));
    f.run(['config']);
    assert.equal(readFileSync(stable, 'utf8'), installed === '0.0.1' ? readFileSync(cli, 'utf8') : original);
  }
  // Reproduce an old prompt-hook bundle running after a newer fixed copy was installed.
  const f = fixture(), stable = path.join(f.home, 'bin', 'scopeburn.js');
  mkdirSync(path.dirname(stable));
  writeFileSync(stable, readFileSync(cli, 'utf8').replace(`version: "${current}"`, 'version: "99.0.0"'));
  const before = readFileSync(stable, 'utf8');
  writeFileSync(path.join(f.settings, 'settings.json'), JSON.stringify({ statusLine: { command: `node "${stable}" statusline` } }));
  f.run(['hook', 'prompt']);
  assert.equal(readFileSync(stable, 'utf8'), before);
});

function roadmapFixture() {
  const f = fixture();
  const logs = path.join(f.settings, 'projects', 'synthetic');
  mkdirSync(logs, { recursive: true });
  const rows = [], md = [];
  for (let i = 0; i < 5; i++) {
    const date = new Date(now - (6 - i) * 86400000).toISOString().slice(0, 10);
    md.push(`- [x] {done${i}} Finished ~S @start(${date}) @done(${date})`);
    rows.push({ type: 'assistant', cwd: f.dir, sessionId: `synthetic${i}`, timestamp: `${date}T12:00:00`, requestId: `r${i}`, entrypoint: 'cli', message: { id: `m${i}`, model: 'claude-sonnet-4-5', content: [], usage: { input_tokens: 1000000, output_tokens: 0 } } });
  }
  md.push('- [ ] {a} Waiting ~S', '- [ ] {b} Started ~M @start(2026-12-01)', '- [ ] {c} Waiting ~L');
  rows.push({ ...rows[0], sessionId: 'recent', timestamp: new Date(now - 3600000).toISOString(), requestId: 'recent', message: { ...rows[0].message, id: 'recent' } });
  writeFileSync(path.join(f.dir, 'ROADMAP.md'), md.join('\n'));
  writeFileSync(path.join(logs, 'synthetic.jsonl'), rows.map(r => JSON.stringify(r)).join('\n'));
  return f;
}

test('roadmap keeps JSON project structure, emits weekly numbers/items and one missing-sample hint', () => {
  const f = roadmapFixture();
  const before = JSON.parse(f.run(['roadmap', f.dir, '--json']));
  assert.equal(before._weekly, null);
  const text = f.run(['roadmap', f.dir, '--items']);
  assert.equal(text.split('weekly figures appear').length - 1, 1);
  assert.ok(!text.includes('% wk') && !text.includes('% of a weekly limit'));
  writeFileSync(path.join(f.home, 'calibration.jsonl'), JSON.stringify({ ...claude(), week: { pct: 40, resetsAt: now + 3600000 } }) + '\n');
  const after = JSON.parse(f.run(['roadmap', f.dir, '--json']));
  const key = Object.keys(after).find(k => k !== '_weekly')!;
  assert.deepEqual(Object.keys(after[key]), Object.keys(before[key]));
  assert.ok(after[key].projection.weekPct > 0);
  assert.equal(after[key].projection.fitsThisWeek[0], 'b');
  assert.equal(after._weekly.remainingPct, 60);
  assert.ok(after[key].costs.byItemWeekPct.done0 > 0);
  const weeklyText = f.run(['roadmap', f.dir, '--items']);
  assert.match(weeklyText, /≈ [\d.]+% wk/);
  assert.match(weeklyText, /rough: 1 samples/);
  assert.match(weeklyText, /this week: ≈ 60.0% left/);
  assert.match(weeklyText, /fits: \{b\} ~M/);
  assert.match(weeklyText, /five-hour windows/);
  const multiple = f.run(['roadmap', f.dir, f.dir]);
  assert.equal(multiple.split('all projects:').length - 1, 1);
  assert.match(multiple, /fits are per project; they share the same weekly limit/);
  writeFileSync(path.join(f.home, 'calibration.jsonl'), JSON.stringify({ ...claude(), week: { pct: 99, resetsAt: now + 3600000 } }) + '\n');
  assert.match(f.run(['roadmap', f.dir]), /fits: none \(first open item ≈ [\d.]+% of a week\)/);
  const report = path.join(f.dir, 'report.html');
  f.run(['report', '--out', report]);
  const html = readFileSync(report, 'utf8');
  assert.match(html, /"weekPct":/);
  assert.match(html, /"fitsThisWeek":\[\]/);
});

test('Codex summary is refreshed by commands and probes only scan recent rollout days', () => {
  const f = fixture();
  const row = (ts: number, pct: number) => JSON.stringify({ timestamp: new Date(ts).toISOString(), type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: pct, window_minutes: 300, resets_at: Math.floor((now + 3600000) / 1000) } } } });
  (f.env as Record<string, string | undefined>).TZ = 'UTC'; // folder below is the UTC date; local-date folders are covered by the next test
  const today = path.join(f.cx, 'sessions', ...new Date(now).toISOString().slice(0, 10).split('-'));
  const ancient = path.join(f.cx, 'sessions', '2000', '01', '01');
  mkdirSync(today, { recursive: true }); mkdirSync(ancient, { recursive: true });
  writeFileSync(path.join(today, 'rollout-new.jsonl'), row(now, 20));
  writeFileSync(path.join(ancient, 'rollout-old.jsonl'), row(now + 1000, 45));
  writeFileSync(path.join(f.home, 'config.json'), JSON.stringify({ liveLimits: true, liveLimitsConsent: { version: 1 } }));
  f.run(['limits-probe']); // PATH is empty: never runs the real Claude CLI.
  const file = path.join(f.home, 'codex-limits-latest.json');
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).primary.usedPercent, 20);
  f.run(['usage', '--provider', 'all', '--json']);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).primary.usedPercent, 45);
});

test('probe scan uses local-date folders (Codex names them by local date, not UTC)', async () => {
  const dir = mkdtempSync(path.join(tmp, 'tz-'));
  const saved = { TZ: process.env.TZ, CODEX_HOME: process.env.CODEX_HOME, SCOPEBURN_HOME: process.env.SCOPEBURN_HOME };
  try {
    process.env.TZ = 'Pacific/Kiritimati'; // UTC+14: at 20:00 UTC on 12-20 the local date is already 12-21
    process.env.CODEX_HOME = path.join(dir, 'codex');
    process.env.SCOPEBURN_HOME = path.join(dir, 'data');
    const at = Date.UTC(2026, 11, 20, 20, 0);
    const folder = path.join(dir, 'codex', 'sessions', '2026', '12', '21');
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, 'rollout-a.jsonl'), JSON.stringify({ timestamp: new Date(at).toISOString(), type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: 33, window_minutes: 300, resets_at: Math.floor((at + 3600000) / 1000) } } } }));
    const { refreshCodexLimits } = await import('../src/sources/codex.ts');
    await refreshCodexLimits(at);
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'data', 'codex-limits-latest.json'), 'utf8')).primary.usedPercent, 33);
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('limits hint repeats independently of hook flags, dashboard receives the same current hint', () => {
  const f = fixture();
  f.hints();
  const sessions = path.join(f.cx, 'sessions');
  mkdirSync(sessions);
  writeFileSync(path.join(sessions, 'rollout-current.jsonl'), JSON.stringify({ timestamp: new Date(now).toISOString(), type: 'event_msg', payload: { type: 'token_count', rate_limits: {
    primary: { used_percent: 20, resets_at: Math.floor((now + 3600000) / 1000) }, secondary: { used_percent: 12, resets_at: Math.floor((now + 86400000) / 1000) },
  } } }));
  assert.match(f.run(['hook', 'live']), /Codex/);
  const hint = '→ Codex has room (5h 20%, week 12%): hand the next implementation task to Codex';
  for (let i = 0; i < 2; i++) assert.ok(f.run(['limits']).includes(hint));
  const file = path.join(f.dir, 'report.html');
  f.run(['report', '--out', file]);
  assert.ok(readFileSync(file, 'utf8').includes(JSON.stringify(hint)));
  f.run(['config', '--handoff-hint', 'off']);
  assert.ok(!f.run(['limits']).includes('Codex has room'));
});

test('fits stop at the first item that does not fit, even if a later one would', () => {
  const roadmap = parseRoadmap('- [ ] {big} Big ~L\n- [ ] {small} Small ~S\n');
  const tl = timelines([{ ts: now, source: 'working-tree', commit: null, roadmap }]);
  const proj = { remainingPoints: 1, usdPerPoint: 10, basis: 'project' as const, basedOnItems: 5, usd: 10 };
  const week = { capUsd: 100, capSamples: 2, remainingPct: 15, resetsAt: now + 3600000 };
  assert.deepEqual(weeklyProjection(tl, proj, week)?.fitsThisWeek, []);
});

test('remaining weekly budget prefers the reported percentage over local spend', () => {
  // 10 spent before the 40% sample (cap 25), 10 more after it: local spend says 80% used, the report says 40%.
  const ix = { ts: [now - 1000, now - 50], cum: [0, 10, 20] };
  const sample = { ...claude(), ts: now - 100, week: { pct: 40, resetsAt: now + 86400000 } };
  assert.equal(weeklyBudget(ix, [sample], now)?.remainingPct, 60);
});

test('hand-off hint stays silent inside the probe\'s own claude run', () => {
  const f = fixture();
  f.hints();
  (f.env as Record<string, string | undefined>).SCOPEBURN_PROBE = '1';
  assert.equal(f.run(['hook', 'live']), '');
  writeFileSync(path.join(f.dir, 'ROADMAP.md'), '- [ ] {a} A ~S\n');
  assert.equal(f.run(['hook', 'prompt'], JSON.stringify({ prompt: 'plan the roadmap', cwd: f.dir })), ''); // no roadmap note either
});

test('a weekly hand-off flag survives past a day while its window is still open', () => {
  const f = fixture();
  f.hints();
  const week = { ...claude(), five: null, week: { pct: 92, resetsAt: now + 4 * 86400000 } };
  writeFileSync(path.join(f.home, 'calibration.jsonl'), JSON.stringify(week) + '\n');
  assert.match(f.run(['hook', 'live']), /weekly limit at 92%/);
  const flag = path.join(f.home, 'handoff', `${week.week.resetsAt}-90.flag`);
  const old = new Date(now - 2 * 86400000);
  utimesSync(flag, old, old);
  assert.equal(f.run(['hook', 'live']), '');
});
