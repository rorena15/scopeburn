import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { buildSync } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const tmp = mkdtempSync(path.join(os.tmpdir(), 'scopeburn-sl-'));
after(() => rmSync(tmp, { recursive: true, force: true }));
const cli = path.join(tmp, 'build', 'scopeburn.mjs');
buildSync({ entryPoints: [path.join(root, 'src/cli.ts')], bundle: true, platform: 'node', format: 'esm', target: 'node18', loader: { '.html': 'text', '.md': 'text' }, outfile: cli });
const claude = path.join(tmp, 'claude');
const home = path.join(tmp, 'sb');
const env = { ...process.env, CLAUDE_CONFIG_DIR: claude, SCOPEBURN_HOME: home };
const run = (args: string[], input?: string) => spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8', input, timeout: 15000 });
const settings = () => JSON.parse(readFileSync(path.join(claude, 'settings.json'), 'utf8'));
const payload = JSON.stringify({ rate_limits: { five_hour: { used_percentage: 40, resets_at: 2000000000 }, seven_day: { used_percentage: 9, resets_at: 2000500000 } } });
const samples = () => (existsSync(path.join(home, 'calibration.jsonl')) ? readFileSync(path.join(home, 'calibration.jsonl'), 'utf8').trim().split('\n').filter(Boolean).length : 0);

test('config --statusline on installs a stable copy and wraps the old status line; off restores it', () => {
  require_dir(claude);
  writeFileSync(path.join(claude, 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'echo old' }, other: 1 }, null, 2));
  const on = run(['config', '--statusline', 'on']);
  assert.equal(on.status, 0, on.stderr);
  assert.equal(JSON.parse(on.stdout).statusline, 'on');
  const stable = path.join(home, 'bin', 'scopeburn.js');
  assert.ok(existsSync(stable), 'stable copy written');
  assert.ok(settings().statusLine.command.includes(stable), 'settings point at the stable copy, not the build/npx path');
  assert.equal(settings().other, 1);
  assert.equal(JSON.parse(on.stdout).statuslineWrapped, 'echo old');

  const off = run(['config', '--statusline', 'off']);
  assert.equal(off.status, 0, off.stderr);
  assert.equal(JSON.parse(off.stdout).statusline, 'off');
  assert.equal(settings().statusLine.command, 'echo old');
  assert.equal(run(['config', '--statusline', 'maybe']).status === 0, false);
});

test('record-limits off keeps the status line output but records no samples', () => {
  const before = samples();
  assert.equal(run(['config', '--record-limits', 'off']).status, 0);
  const r = run(['statusline'], payload);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /5h 40%/);
  assert.equal(samples(), before);
  assert.equal(run(['config', '--record-limits', 'on']).status, 0);
  run(['statusline'], payload);
  assert.equal(samples(), before + 1);
});

function require_dir(d: string) {
  spawnSync(process.execPath, ['-e', `require('fs').mkdirSync(${JSON.stringify(d)},{recursive:true})`]);
}
