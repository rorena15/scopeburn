import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, realpathSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { buildSync } from 'esbuild';
import { limitsProbe } from '../src/live-limits.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const tmp = mkdtempSync(path.join(os.tmpdir(), 'scopeburn-live-'));
after(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
const cli = path.join(tmp, 'build', 'scopeburn.mjs');
buildSync({ entryPoints: [path.join(root, 'src/cli.ts')], bundle: true, platform: 'node', format: 'esm', target: 'node18', loader: { '.html': 'text', '.md': 'text' }, outfile: cli });
const event = { type: 'rate_limit_event', rate_limit_info: { unifiedWindows: {
  five_hour: { utilization: 0.29, resetsAt: 1797760800 }, seven_day: { utilization: 0.56, resetsAt: 1798333200 },
} }, session_id: '00000000-0000-0000-0000-000000000002' };

function fixture() {
  const dir = mkdtempSync(path.join(tmp, 'case-'));
  const home = path.join(dir, 'sb');
  const claude = path.join(dir, 'settings');
  // Spaces and shell metacharacters exercise the Windows batch quoting path.
  const bin = path.join(dir, 'fake cli & tools');
  for (const d of [home, claude, bin]) mkdirSync(d, { recursive: true });
  const env = { ...process.env, SCOPEBURN_HOME: home, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: path.join(dir, 'codex'), PATH: bin, PATHEXT: '.CMD', SCOPEBURN_PROBE: undefined };
  const run = (args: string[], extra = {}) => spawnSync(process.execPath, [cli, ...args], { env: { ...env, ...extra }, encoding: 'utf8', input: '{}', timeout: 15000 });
  const configFile = path.join(home, 'config.json');
  const settingsFile = path.join(claude, 'settings.json');
  const stateFile = path.join(home, 'live-limits-state.json');
  const sampleFile = path.join(home, 'calibration.jsonl');
  const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
  const enable = () => writeFileSync(configFile, JSON.stringify({ liveLimits: true, liveLimitsConsent: { at: new Date().toISOString(), version: 1 } }));
  const fake = (body: string) => {
    const script = path.join(bin, 'fake.cjs');
    writeFileSync(script, body);
    const executable = path.join(bin, process.platform === 'win32' ? 'claude.cmd' : 'claude');
    writeFileSync(executable, process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "%~dp0fake.cjs" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    chmodSync(executable, 0o755);
  };
  return { dir, home, claude, bin, env, run, configFile, settingsFile, stateFile, sampleFile, json, enable, fake };
}

test('live limits require consent; install/off preserve prompt and unrelated hooks', () => {
  const f = fixture();
  assert.equal(JSON.parse(f.run(['config']).stdout).liveLimits, 'off');
  const denied = f.run(['config', '--live-limits', 'on']);
  assert.equal(denied.status, 1);
  assert.match(denied.stderr, /Live limits \(off by default\)/);
  assert.equal(existsSync(f.configFile), false);
  const prompt = { type: 'command', command: 'node "scopeburn.js" hook prompt', timeout: 5 };
  const other = { type: 'command', command: 'echo custom' };
  writeFileSync(f.settingsFile, JSON.stringify({ other: 1, hooks: { UserPromptSubmit: [{ matcher: 'x', hooks: [prompt, other] }] } }, null, 4));
  const on = f.run(['config', '--live-limits', 'on', '--yes']);
  assert.equal(on.status, 0, on.stderr);
  assert.equal(JSON.parse(on.stdout).liveLimits, 'on');
  assert.equal(f.json(f.configFile).liveLimits, true);
  assert.equal(f.json(f.configFile).liveLimitsConsent.version, 1);
  assert.ok(Number.isFinite(Date.parse(f.json(f.configFile).liveLimitsConsent.at)));
  assert.deepEqual(f.json(f.settingsFile).hooks.UserPromptSubmit[0], { matcher: 'x', hooks: [prompt, other] });
  const live = f.json(f.settingsFile).hooks.UserPromptSubmit[1].hooks[0];
  assert.equal(live.command, `node "${path.join(f.home, 'bin', 'scopeburn.js')}" hook live`);
  assert.equal(live.timeout, 5);
  assert.ok(existsSync(path.join(f.home, 'bin', 'scopeburn.js')));
  assert.match(readFileSync(f.settingsFile, 'utf8'), /\n {4}"/);
  assert.equal(f.run(['config', '--live-limits', 'on', '--yes']).status, 0);
  assert.equal(f.json(f.settingsFile).hooks.UserPromptSubmit.length, 2);
  assert.equal(f.run(['hook', 'uninstall']).status, 0);
  assert.ok(f.json(f.settingsFile).hooks.UserPromptSubmit.some((g: any) => g.hooks.some((h: any) => /hook live$/.test(h.command))));
  assert.equal(f.run(['config', '--live-limits', 'off']).status, 0);
  assert.equal(f.json(f.configFile).liveLimits, false);
  assert.equal(f.json(f.configFile).liveLimitsConsent, null);
  assert.deepEqual(f.json(f.settingsFile).hooks.UserPromptSubmit, [{ matcher: 'x', hooks: [other] }]);
  assert.equal(f.run(['config', '--live-limits', 'on']).status, 1, 're-enable needs fresh consent');
  assert.equal(f.run(['config', '--live-limits', 'maybe']).status, 1);
});

test('off removes only the live hook and retains the prompt hook', () => {
  const f = fixture();
  f.run(['config', '--live-limits', 'on', '--yes']);
  f.run(['hook', 'install']);
  f.run(['config', '--live-limits', 'off']);
  const hooks = f.json(f.settingsFile).hooks.UserPromptSubmit.flatMap((g: any) => g.hooks);
  assert.equal(hooks.length, 1);
  assert.match(hooks[0].command, /hook prompt$/);
});

test('live hook alone preserves a stable CLI whose version cannot be read', () => {
  const f = fixture();
  assert.equal(f.run(['config', '--live-limits', 'on', '--yes']).status, 0);
  const stable = path.join(f.home, 'bin', 'scopeburn.js');
  writeFileSync(stable, 'stale');
  assert.equal(f.run(['config']).status, 0);
  assert.equal(readFileSync(stable, 'utf8'), 'stale');
});

test('hook is silent with recursion marker, no consent, recent attempt or active lock', () => {
  for (const mode of ['recursion', 'off', 'consent', 'recent', 'lock', 'broken']) {
    const f = fixture();
    f.enable();
    if (mode === 'off') writeFileSync(f.configFile, '{}');
    if (mode === 'consent') writeFileSync(f.configFile, '{"liveLimits":true,"liveLimitsConsent":{"version":2}}');
    if (mode === 'broken') writeFileSync(f.configFile, 'broken');
    if (mode === 'recent') writeFileSync(f.stateFile, JSON.stringify({ lastAttempt: Date.now() }));
    if (mode === 'lock') writeFileSync(path.join(f.home, 'live-limits.lock'), '');
    const before = existsSync(f.stateFile) ? readFileSync(f.stateFile, 'utf8') : null;
    const result = f.run(['hook', 'live'], mode === 'recursion' ? { SCOPEBURN_PROBE: '' } : {});
    assert.equal(result.status, 0, mode);
    assert.equal(result.stdout + result.stderr, '', mode);
    assert.equal(existsSync(f.stateFile) ? readFileSync(f.stateFile, 'utf8') : null, before, mode);
  }
});

test('concurrent hooks launch once and recover a stale lock', async () => {
  const f = fixture();
  f.enable();
  const bin = path.join(f.home, 'bin');
  mkdirSync(bin);
  const marker = path.join(f.home, 'launches');
  writeFileSync(path.join(bin, 'scopeburn.js'), `require('fs').appendFileSync(${JSON.stringify(marker)}, '1');`);
  const lock = path.join(f.home, 'live-limits.lock');
  writeFileSync(lock, '');
  const stale = new Date(Date.now() - 3 * 60_000);
  utimesSync(lock, stale, stale);
  const outputs = await Promise.all(Array.from({ length: 6 }, () => new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'hook', 'live'], { env: f.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', c => output += c);
    child.stderr.on('data', c => output += c);
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve(output) : reject(new Error(String(code))));
    child.stdin.end('{}');
  })));
  assert.deepEqual(outputs, Array(6).fill(''));
  // The launch is detached; slow CI runners can take seconds. Wait for it, then a little longer to catch a second launch.
  const read = () => (existsSync(marker) ? readFileSync(marker, 'utf8') : '');
  for (let i = 0; i < 150 && !read(); i++) await new Promise(resolve => setTimeout(resolve, 100));
  await new Promise(resolve => setTimeout(resolve, 1000));
  assert.equal(read(), '1');
  assert.ok(f.json(f.stateFile).lastAttempt > Date.now() - 10000);
  assert.equal(existsSync(lock), false);
});

test('probe saves server windows and uses the exact args, isolated cwd and recursion marker', () => {
  const f = fixture();
  f.enable();
  const capture = path.join(f.home, 'invocation.json');
  f.fake(`require('fs').writeFileSync(${JSON.stringify(capture)}, JSON.stringify({args:process.argv.slice(2),cwd:process.cwd(),probe:process.env.SCOPEBURN_PROBE})); console.log('not json'); console.log(${JSON.stringify(JSON.stringify(event))});`);
  const r = f.run(['limits-probe']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout + r.stderr, '');
  const sample = f.json(f.sampleFile);
  assert.equal(sample.source, 'probe');
  assert.equal(sample.session, event.session_id);
  assert.deepEqual(sample.five, { pct: 29, resetsAt: 1797760800000 }); // 0.29 * 100 is 28.999999999999996 unrounded
  assert.deepEqual(sample.week, { pct: 56, resetsAt: 1798333200000 });
  const invocation = f.json(capture);
  // macOS temp paths resolve through /private; compare real paths on both sides.
  assert.deepEqual({ ...invocation, cwd: realpathSync(invocation.cwd) }, { args: ['-p', '--model', 'haiku', '--output-format', 'stream-json', '--verbose', '--max-turns', '1', '--no-session-persistence', 'Reply with the single word: ok'], cwd: realpathSync(f.home), probe: '1' });
  assert.equal(f.json(f.stateFile).lastResult, 'ok');
  assert.ok(f.json(f.stateFile).lastResultAt > 0);
});

test('probe ignores missing/invalid windows, records failures and requires consent', () => {
  for (const mode of ['no-limits', 'invalid', 'no-claude', 'error', 'off']) {
    const f = fixture();
    if (mode !== 'off') f.enable();
    if (mode !== 'no-claude') f.fake(mode === 'error' ? 'process.exit(2)' : mode === 'invalid'
      ? `console.log(JSON.stringify({type:'rate_limit_event',rate_limit_info:{unifiedWindows:{five_hour:{utilization:5},seven_day:{utilization:-1}}}}))`
      : `console.log(JSON.stringify({type:'result',result:'ok'}))`);
    const r = f.run(['limits-probe']);
    assert.equal(r.status, 0);
    assert.equal(r.stdout + r.stderr, '');
    assert.equal(existsSync(f.sampleFile), false, mode);
    if (mode === 'off') assert.equal(existsSync(f.stateFile), false);
    else assert.equal(f.json(f.stateFile).lastResult, mode === 'invalid' ? 'no-limits' : mode);
  }
});

test('probe never resolves claude from the current directory or relative PATH entries', () => {
  const f = fixture();
  f.enable();
  f.fake(`console.log(${JSON.stringify(JSON.stringify(event))});`);
  const result = spawnSync(process.execPath, [cli, 'limits-probe'], {
    cwd: f.bin, env: { ...f.env, PATH: `.${path.delimiter}` }, encoding: 'utf8', timeout: 15000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout + result.stderr, '');
  assert.equal(existsSync(f.sampleFile), false);
  assert.equal(f.json(f.stateFile).lastResult, 'no-claude');
});

test('probe timeout returns silently and records timeout', async () => {
  const f = fixture();
  f.enable();
  const started = path.join(f.home, 'started');
  // Safety exit also prevents an orphan if this host denies Windows taskkill.
  f.fake(`require('fs').writeFileSync(${JSON.stringify(started)}, String(process.pid)); setTimeout(() => process.exit(0), 3000);`);
  const saved = { ...process.env };
  try {
    Object.assign(process.env, f.env);
    delete process.env.SCOPEBURN_PROBE;
    await limitsProbe(1500);
    assert.equal(existsSync(started), true);
    assert.equal(f.json(f.stateFile).lastResult, 'timeout');
    assert.equal(existsSync(f.sampleFile), false);
    // Permit Windows to finish releasing the fake process's working directory.
    await new Promise(resolve => setTimeout(resolve, 2000));
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
});

test('limits --live refreshes despite a recent attempt; off only prints enabling advice', () => {
  const f = fixture();
  f.fake(`console.log(${JSON.stringify(JSON.stringify(event))});`);
  const off = f.run(['limits', '--live', '--json']);
  assert.equal(off.status, 0, off.stderr);
  assert.match(off.stderr, /config --live-limits on/);
  assert.equal(JSON.parse(off.stdout).samples, 0);
  assert.equal(existsSync(f.stateFile), false);
  f.enable();
  writeFileSync(f.stateFile, JSON.stringify({ lastAttempt: Date.now() }));
  const on = f.run(['limits', '--live', '--json']);
  assert.equal(on.status, 0, on.stderr);
  assert.equal(JSON.parse(on.stdout).samples, 1);
  assert.equal(f.json(f.stateFile).lastResult, 'ok');
});
