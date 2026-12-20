import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const tmp = mkdtempSync(path.join(tmpdir(), 'scopeburn-smoke-'));
const repo = path.join(tmp, 'demo repo');
const env = { ...process.env, CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), SCOPEBURN_HOME: path.join(tmp, 'scopeburn'),
  CODEX_HOME: path.join(tmp, 'codex'),
  npm_config_cache: path.join(tmp, 'npm-cache'), npm_config_offline: 'true', npm_config_update_notifier: 'false',
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig'),
  GIT_AUTHOR_NAME: 'Smoke', GIT_AUTHOR_EMAIL: 'smoke@example.invalid', GIT_COMMITTER_NAME: 'Smoke', GIT_COMMITTER_EMAIL: 'smoke@example.invalid' };

function run(command, args, cwd = root) {
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8', timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed (${result.status}): ${result.error ?? ''}\n${result.stdout ?? ''}\n${result.stderr ?? ''}`);
  return result.stdout;
}

// .cmd files cannot be spawned without a shell on Windows. Invoke npm's JS entrypoint instead.
function npm(args, cwd = root) {
  const cli = process.env.npm_execpath ?? [
    path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'),
    path.join(path.dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js'),
    ...(process.env.PATH ?? '').split(path.delimiter).map((dir) => path.join(dir, 'node_modules/npm/bin/npm-cli.js')),
  ].find((candidate) => existsSync(candidate));
  if (cli) return run(process.execPath, [cli, ...args], cwd);
  return run(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, cwd);
}

try {
  mkdirSync(repo);
  writeFileSync(env.GIT_CONFIG_GLOBAL, '');
  run('git', ['init', '-q', repo]);
  const date = new Date().toISOString().slice(0, 10);
  writeFileSync(path.join(repo, 'ROADMAP.md'), `# Smoke\nstage: beta\n- [x] {smoke.done} Finished ~S @decided(${date}) @done(${date})\n- [ ] {smoke.open} Remaining ~S @decided(${date})\n`);
  run('git', ['add', 'ROADMAP.md'], repo);
  run('git', ['-c', 'commit.gpgsign=false', 'commit', '-qm', '{smoke.done} Synthetic fixture'], repo);
  const logs = path.join(env.CLAUDE_CONFIG_DIR, 'projects', repo.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(logs, { recursive: true });
  const fixture = readFileSync(new URL('../test/fixtures/smoke/s1.jsonl', import.meta.url), 'utf8');
  writeFileSync(path.join(logs, 's1.jsonl'), fixture.trim().split(/\r?\n/).map((line) => JSON.stringify({ ...JSON.parse(line), cwd: repo, timestamp: new Date().toISOString() })).join('\n') + '\n');
  const codexLogs = path.join(env.CODEX_HOME, 'sessions');
  mkdirSync(codexLogs, { recursive: true });
  writeFileSync(path.join(codexLogs, 'rollout-smoke.jsonl'), [
    {type:'session_meta', payload:{session_id:'smoke-codex', cwd:repo}},
    {timestamp:new Date().toISOString(), type:'event_msg', payload:{type:'token_count', info:{total_token_usage:{input_tokens:100, cached_input_tokens:20, output_tokens:10, reasoning_output_tokens:5}}}},
  ].map(r => JSON.stringify(r)).join('\n') + '\n');

  npm(['run', 'build']);
  const packed = JSON.parse(npm(['pack', '--json', '--ignore-scripts', '--pack-destination', tmp, '--offline']));
  const install = path.join(tmp, 'installed');
  mkdirSync(install);
  npm(['install', '--prefix', install, '--ignore-scripts', '--no-audit', '--no-fund', '--offline', '--package-lock=false', path.join(tmp, packed[0].filename)]);
  const cli = path.join(install, 'node_modules', 'scopeburn', 'dist', 'scopeburn.js');
  const usage = run(process.execPath, [cli, 'usage', '--json'], repo);
  const totals = Object.values(JSON.parse(usage));
  assert.equal(totals.length, 1);
  assert.equal(totals[0].input, 123);
  assert.equal(totals[0].total, 198);
  console.log('usage: input=123, total=198');
  const allAI = JSON.parse(run(process.execPath, [cli, 'usage', '--provider', 'all', '--json'], repo));
  assert.equal(allAI.find(r => r.provider === 'claude').total, 198);
  assert.equal(allAI.find(r => r.provider === 'codex').total, 110);
  assert.equal(allAI.find(r => r.provider === 'codex').usd, null);
  console.log('usage --provider all: Claude=198, Codex=110, Codex unpriced');
  const roadmap = run(process.execPath, [cli, 'roadmap', repo], repo);
  assert.ok(roadmap.includes('{smoke.open}'), roadmap);
  assert.ok(roadmap.includes('done 1 (50%)'), roadmap);
  console.log('roadmap: done=1, open=smoke.open');
  const html = path.join(tmp, 'r.html');
  const report = run(process.execPath, [cli, 'report', '--out', html], repo);
  assert.ok(report.includes('dashboard written to'), report);
  assert.ok(statSync(html).size > 0);
  assert.ok(readFileSync(html, 'utf8').includes('smoke.open'));
  console.log('report: r.html exists, contains smoke.open');
  console.log('smoke: passed (installed npm pack artifact)');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
