import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { buildSync } from 'esbuild';
import { codexFiles, loadCodex, otherRepo, otherTokens, parseCodexFile, type OtherRecord } from '../src/sources/codex.ts';
import { extractUsage } from '../src/sources/record.ts';
import { collaborationStats, otherItemCosts } from '../src/sources/other.ts';
import { itemCosts, itemValues } from '../src/itemcost.ts';
import { timelines, type Snapshot } from '../src/history.ts';
import { parseRoadmap } from '../src/roadmap.ts';
import { loadPrices } from '../src/prices.ts';
import { buildReportData } from '../src/report-data.ts';
import { loadConfig } from '../src/config.ts';
import type { Attributed } from '../src/attribute.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const tmp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'scopeburn-multi-test-')));
const previousHome = process.env.SCOPEBURN_HOME;
process.env.SCOPEBURN_HOME = path.join(tmp, 'data');
after(() => {
  if (previousHome === undefined) delete process.env.SCOPEBURN_HOME; else process.env.SCOPEBURN_HOME = previousHome;
  assert.ok(path.resolve(tmp).startsWith(realpathSync.native(os.tmpdir()) + path.sep));
  rmSync(tmp, { recursive: true, force: true });
});
const fixture = fileURLToPath(new URL('./fixtures/codex/rollout-synthetic.jsonl', import.meta.url));

test('Codex cumulative deltas, duplicates, reset fallback, null info and roles', async () => {
  const parsed = await parseCodexFile(fixture);
  assert.equal(parsed.records.length, 3);
  assert.deepEqual(parsed.records.map(r => otherTokens(r.usage)), [110, 60, 11]); // = total_tokens deltas: Codex output already includes reasoning
  assert.deepEqual(parsed.records.map(r => r.role), ['review', 'implement', 'implement']);
  assert.deepEqual(parsed.records.map(r => r.model), ['test-model', 'test-next', 'test-next']);
  assert.equal(parsed.records[0].usage.input, 80);
  assert.equal(parsed.limits.length, 2);
  assert.equal(parsed.limits[0].primary!.resetsAt, Date.parse('2026-12-01T11:00:00Z'));
  assert.equal(parsed.limits[1].secondary!.usedPercent, 40);
  assert.ok(!JSON.stringify(parsed).includes('PRIVATE_CONVERSATION_SENTINEL'));
});

test('Codex missing context fields, cache write, unknown role/model and absent usage', async () => {
  const file = path.join(tmp, 'rollout-unknown.jsonl');
  writeFileSync(file, [
    {type:'session_meta', payload:{session_id:'unknown'}}, {type:'turn_context', payload:{}},
    {timestamp:'bad', type:'event_msg', payload:{type:'token_count', info:{total_token_usage:{input_tokens:999}}}},
    {timestamp:'2026-12-01T00:00:00Z', type:'event_msg', payload:{type:'token_count', info:{total_token_usage:{input_tokens:5, cache_write_input_tokens:3}}}},
  ].map(r => JSON.stringify(r)).join('\n'));
  const {records} = await parseCodexFile(file);
  assert.equal(records.length, 1);
  assert.equal(records[0].role, null);
  assert.equal(records[0].model, 'codex-unknown');
  assert.equal(records[0].usage.cacheWrite, 3);
});

test('worktrees resolve to main, aliases use longest complete prefix', () => {
  const main = path.join(tmp, 'main'), work = path.join(tmp, 'work'), copy = path.join(tmp, 'copy');
  mkdirSync(path.join(main, '.git', 'worktrees', 'work'), {recursive:true});
  mkdirSync(work); mkdirSync(copy);
  writeFileSync(path.join(work, '.git'), 'gitdir: ' + path.join(main, '.git', 'worktrees', 'work') + '\n');
  assert.equal(otherRepo(path.join(work, 'src')), main);
  const aliases = {[copy]:main, [path.join(copy, 'deep')]:work};
  assert.equal(otherRepo(path.join(copy, 'deep', 'src'), aliases), main);
  const alternate = path.join(tmp, 'alternate');
  mkdirSync(path.join(alternate, '.git'), {recursive:true});
  assert.equal(otherRepo(path.join(copy, 'deep', 'src'), {...aliases, [path.join(copy,'deep')]:alternate}), alternate);
  assert.equal(otherRepo(copy + '-unrelated', aliases), null);
});

test('Codex cache reuses unchanged files, reparses appended data, invalidates aliases', async () => {
  const dir = path.join(tmp, 'sessions', 'day'); mkdirSync(dir, {recursive:true});
  const file = path.join(dir, 'rollout-cache.jsonl'); writeFileSync(file, readFileSync(fixture));
  const files = codexFiles(path.join(tmp, 'sessions'));
  assert.deepEqual(files, [file]);
  assert.equal((await loadCodex(files, false, {})).reparsed, 1);
  assert.equal((await loadCodex(files, false, {})).reparsed, 0);
  writeFileSync(file, readFileSync(file, 'utf8') + '\n{}\n');
  assert.equal((await loadCodex(files, false, {})).reparsed, 1);
  assert.equal((await loadCodex(files, false, {[tmp]:tmp})).reparsed, 1);
  assert.ok(!readFileSync(path.join(process.env.SCOPEBURN_HOME!, 'cache/codex-v2.json'), 'utf8').includes('PRIVATE_CONVERSATION_SENTINEL'));
  assert.equal((await loadCodex([], false, {})).records.length, 0);
});

test('record extracts nested aliases, sums independent calls, avoids ancestor and alias duplication', () => {
  assert.deepEqual(extractUsage(JSON.stringify({model:'fake', usage:{input_tokens:30, inputTokens:30, outputTokens:5, cached_tokens:4, reasoning_tokens:2, details:{input_tokens:30}}})),
    {model:'fake', usage:{input:30, output:5, cachedInput:4, cacheWrite:0, reasoning:2}});
  assert.equal(extractUsage('prefix\n' + JSON.stringify({usage:{promptTokenCount:10}}) + '\n' + JSON.stringify({usage:{prompt_tokens:20}}))!.usage.input, 30);
  assert.equal(extractUsage('conversation only'), null);
  // Real agy --output-format json shape (2026-12)
  assert.deepEqual(extractUsage(JSON.stringify({conversation_id:'x', status:'OK', response:'ok', usage:{input_tokens:100, output_tokens:7, thinking_tokens:3, cache_read_tokens:40, total_tokens:150}})),
    {model:'agy-unknown', usage:{input:100, output:7, cachedInput:40, cacheWrite:0, reasoning:3}});
});

const cli = path.join(tmp, 'scopeburn.mjs');
buildSync({entryPoints:[path.join(root,'src/cli.ts')], bundle:true, platform:'node', format:'esm', target:'node18', loader:{'.html':'text','.md':'text'}, outfile:cli});
const env = {...process.env, CODEX_HOME:path.join(tmp,'empty-codex'), CLAUDE_CONFIG_DIR:path.join(tmp,'empty-claude')};
function run(args: string[], home: string) {
  return spawnSync(process.execPath, [cli, ...args], {cwd:tmp, env:{...env, SCOPEBURN_HOME:home}, encoding:'utf8', timeout:15000});
}
test('record forwards stdout and exit status, persists only numeric metadata, no usage means no file', () => {
  const home = path.join(tmp, 'record-data');
  const printed = JSON.stringify({usage:{promptTokenCount:17,candidatesTokenCount:3},modelVersion:'fake', conversation:'PRIVATE_DIALOGUE'});
  const out = run(['record','--',process.execPath,'-e',`console.log(${JSON.stringify(printed)}); process.exitCode=7`, 'PRIVATE_ARGUMENT'], home);
  assert.equal(out.status, 7, out.stderr);
  assert.equal(out.stdout.trim(), printed);
  const saved = readFileSync(path.join(home,'runs-other.jsonl'), 'utf8');
  const record = JSON.parse(saved);
  assert.equal(record.usage.input, 17); assert.equal(record.usage.output, 3);
  assert.equal(record.provider,'other'); assert.equal(record.executable,path.basename(process.execPath));
  assert.ok(!saved.includes('PRIVATE_DIALOGUE')); assert.ok(!saved.includes('PRIVATE_ARGUMENT')); assert.ok(!saved.includes('console.log'));
  const noHome = path.join(tmp,'no-usage');
  const none = run(['record','--',process.execPath,'-e','console.log("hello")'], noHome);
  assert.equal(none.status,0); assert.equal(none.stdout,'hello\n');
  assert.equal(none.stderr.trim(),'scopeburn record: no token usage found in output');
  assert.equal(existsSync(path.join(noHome,'runs-other.jsonl')),false);
});

test('record agy batch shim preserves spaces and shell metacharacters on Windows', {skip:process.platform !== 'win32'}, () => {
  const shim = path.join(tmp,'agy.cmd'), capture = path.join(tmp,'args.json');
  const script = path.join(tmp,'args.cjs');
  writeFileSync(script, 'require("node:fs").writeFileSync(process.argv[2],JSON.stringify(process.argv.slice(3))); console.log(JSON.stringify({usage:{input_tokens:2}}));');
  writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
  const args = ['with space','a&b','a|b','a^b','%PATH%','!PATH!','a"b','trail\\','(x)','한글'];
  const out = run(['record','--',shim,capture,...args],path.join(tmp,'batch-data'));
  assert.equal(out.status,0,out.stderr);
  assert.deepEqual(JSON.parse(readFileSync(capture,'utf8')),args);
  assert.equal(JSON.parse(readFileSync(path.join(tmp,'batch-data','runs-other.jsonl'),'utf8')).provider,'agy');
});

test('generic item attribution preserves Claude values and distributes other tokens by points', () => {
  const repo = path.join(tmp,'nonrepo');
  const tl = timelines([{ts:Date.parse('2026-12-10'), source:'git',commit:null,roadmap:parseRoadmap('- [ ] {A} A ~S @start(2026-12-01)\n- [ ] {B} B ~L @start(2026-12-01)')} as Snapshot]);
  const ts = Date.parse('2026-12-02T12:00:00');
  const u = {input:100,output:20,cacheRead:10,cacheWrite:5,cacheWrite5m:5,cacheWrite1h:0,webSearch:0,fast:false,geoUS:false};
  const usage = [{rec:{ts,model:'claude-sonnet-5',usage:u},shares:[{repo,weight:0.5}],level:'cwd'}] as Attributed[];
  const prices = loadPrices();
  const original = itemCosts(repo,usage,tl,prices);
  const generic = itemValues(repo,[{ts,usd:original.total.usd,tokens:67.5}],tl);
  assert.deepEqual(original,generic);
  const records = [{provider:'codex',repo,ts,usage:{input:70,cachedInput:20,output:5,reasoning:5,cacheWrite:0}}] as OtherRecord[];
  const other = otherItemCosts(repo,records,tl);
  assert.equal(other.codex.byItem.get('A')!.tokens,20);
  assert.equal(other.codex.byItem.get('B')!.tokens,80);
  assert.equal(other.codex.total.usd,0);
  assert.equal(other.agy.total.tokens,0);
});

test('cohort medians require three samples and sufficient known lead times', () => {
  const item = {status:'done',points:2,leadDays:4,aiTokens:{claude:80,codex:20,agy:0}};
  assert.equal(collaborationStats([item,item]).multi,null);
  const stats = collaborationStats([item,item,{...item,leadDays:null}]);
  assert.equal(stats.multi!.tokensPerPoint,50);
  assert.equal(stats.multi!.leadDays,null);
  assert.equal(stats.claude,null);
  assert.equal(collaborationStats([item,item,item]).multi!.leadDays,4);
});

test('report other daily tokens and limits do not enter Claude dollars', async () => {
  const parsed = await parseCodexFile(fixture);
  const report = buildReportData([],loadPrices(),loadConfig(),parsed.records,parsed.limits);
  assert.deepEqual(report.daily,[]);
  assert.equal(report.otherDaily.reduce((n,r) => n+r[4],0),181);
  assert.equal(report.otherLimits!.secondary!.usedPercent,40);
  assert.deepEqual(report.prices.unpriced,[]);
});

test('CLI default Claude JSON stays identical; provider totals and expired Codex limits use fixtures only', () => {
  const home = path.join(tmp, 'cli-home'), codex = path.join(tmp, 'cli-codex'), claude = path.join(tmp, 'cli-claude');
  mkdirSync(path.join(claude, 'projects', 'fake'), {recursive:true});
  const s1 = readFileSync(new URL('./fixtures/smoke/s1.jsonl', import.meta.url),'utf8');
  writeFileSync(path.join(claude,'projects','fake','s1.jsonl'),s1.trim().split(/\r?\n/).map(line => JSON.stringify({...JSON.parse(line),timestamp:'2026-12-01T10:00:00Z'})).join('\n'));
  const call = (args: string[]) => spawnSync(process.execPath,[cli,...args],{cwd:tmp,env:{...env,SCOPEBURN_HOME:home,CODEX_HOME:codex,CLAUDE_CONFIG_DIR:claude},encoding:'utf8',timeout:15000});
  const before = call(['usage','--since','2000-01-01','--json']);
  assert.equal(before.status,0,before.stderr);
  mkdirSync(path.join(codex,'sessions'),{recursive:true});
  writeFileSync(path.join(codex,'sessions','rollout-fixture.jsonl'),readFileSync(fixture));
  const after = call(['usage','--since','2000-01-01','--json']);
  assert.equal(after.stdout,before.stdout);
  const selected = call(['usage','--provider','codex','--since','2000-01-01','--json']);
  assert.equal(selected.status,0,selected.stderr);
  assert.equal(JSON.parse(selected.stdout).reduce((n: number,r: any) => n+r.total,0),181);
  assert.ok(JSON.parse(selected.stdout).every((r: any) => r.usd === null));
  const combined = call(['usage','--provider','all','--since','2000-01-01','--json']);
  const all = JSON.parse(combined.stdout);
  assert.equal(all.find((r: any) => r.provider === 'claude').total,198);
  assert.equal(all.find((r: any) => r.provider === 'codex').total,181);
  const text = call(['usage','--since','2000-01-01']);
  assert.ok(text.stdout.includes('Other AIs (not priced): codex 181 tok'));
  const limits = call(['limits']);
  assert.ok(limits.stdout.includes('Codex secondary: 40%'),limits.stdout);
  assert.ok(limits.stdout.includes('(expired)'));
  const byDay = call(['usage','--provider','all','--since','2000-01-01','--by','day','--json']);
  assert.equal(JSON.parse(byDay.stdout).filter((r: any) => r.provider === 'codex').reduce((n: number,r: any) => n+r.total,0),181);
});

test('Codex counter reset without last_token_usage falls back to the new total; cache writes count in the total', async () => {
  const file = path.join(tmp, 'rollout-reset.jsonl');
  const ev = (ts: string, t: object) => ({timestamp:ts, type:'event_msg', payload:{type:'token_count', info:{total_token_usage:t}}});
  writeFileSync(file, [
    {type:'session_meta', payload:{session_id:'reset'}},
    ev('2026-12-01T00:00:00Z', {input_tokens:100, output_tokens:10}),
    ev('2026-12-01T00:01:00Z', {input_tokens:30, output_tokens:4, cache_write_input_tokens:2}),
  ].map(r => JSON.stringify(r)).join('\n'));
  const {records} = await parseCodexFile(file);
  assert.deepEqual(records.map(r => otherTokens(r.usage)), [110, 36]);
});

test('record refuses line breaks for .cmd shims and runs a .cmd from a path with spaces', { skip: process.platform !== 'win32' }, () => {
  const dir = path.join(tmp, 'with space');
  mkdirSync(dir, {recursive:true});
  const shim = path.join(dir, 'fakeagy.cmd');
  writeFileSync(shim, '@echo {"usage":{"input_tokens":5,"output_tokens":2}}\r\n');
  const home = path.join(tmp, 'rec-home');
  const run = (args: string[]) => spawnSync(process.execPath, [cli, 'record', '--', shim, ...args], {cwd:tmp, env:{...process.env, SCOPEBURN_HOME:home}, encoding:'utf8', timeout:15000});
  const ok = run(['--model', 'm1', 'a b', '50%']);
  assert.equal(ok.status, 0, ok.stderr);
  const saved = readFileSync(path.join(home, 'runs-other.jsonl'), 'utf8');
  assert.match(saved, /"input":5/);
  assert.match(saved, /"model":"m1"/);
  assert.ok(!saved.includes('50%') && !saved.includes('a b'));
  const bad = run(['x\r\ncalc.exe']);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /line breaks/);
});
