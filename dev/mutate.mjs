#!/usr/bin/env node
// Mutation check: break one line at a time and confirm the tests notice.
// Usage: node dev/mutate.mjs dev/mutations/<name>.json [git-ref] [--jobs N] [--only text]
// The JSON holds { "tests": [default test files], "mutations": [{ "name", "file", "from", "to", "tests"?, "note"? }] }.
// A mutation's own "tests" replaces the default list, so each run touches only the tests that cover it.
// Runs in throwaway detached worktrees of the ref (default HEAD), several at once; the working copy is never touched.
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  return i < 0 ? null : argv.splice(i, 2)[1];
};
const jobs = Math.max(1, Number(flag('--jobs') ?? Math.min(4, Math.max(1, os.cpus().length >> 1))));
const only = flag('--only');
const [specFile, ref = 'HEAD'] = argv;
if (!specFile) {
  console.error('usage: node dev/mutate.mjs dev/mutations/<name>.json [git-ref] [--jobs N] [--only text]');
  process.exit(2);
}
const spec = JSON.parse(readFileSync(path.resolve(specFile), 'utf8'));
const mutations = spec.mutations.filter((m) => !only || m.name.includes(only));
const git = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' });

function makeCopy() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'scopeburn-mutate-'));
  const add = git('worktree', 'add', '--detach', dir, ref);
  if (add.status) throw new Error(add.stderr);
  if (existsSync(path.join(root, 'node_modules'))) cpSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), { recursive: true });
  return dir;
}
function removeCopy(dir) {
  git('worktree', 'remove', '--force', dir);
  rmSync(dir, { recursive: true, force: true });
}
const runTests = (dir, tests) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, ['--experimental-loader', './scripts/test-loader.mjs', '--test', ...tests], { cwd: dir, stdio: 'ignore' });
    const timer = setTimeout(() => child.kill(), 300_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });

const started = Date.now();
const copies = [];
let missed = 0;
try {
  for (let i = 0; i < Math.min(jobs, mutations.length); i++) copies.push(makeCopy());
  const allTests = [...new Set(mutations.flatMap((m) => m.tests ?? spec.tests))];
  if ((await runTests(copies[0], allTests)) !== 0) {
    console.error('tests fail before any mutation; fix them first');
    process.exit(2);
  }
  const queue = [...mutations];
  const results = new Map();
  await Promise.all(
    copies.map(async (dir) => {
      for (let m = queue.shift(); m; m = queue.shift()) {
        const file = path.join(dir, m.file);
        const src = readFileSync(file, 'utf8');
        const from = m.from.replace(/\n/g, src.includes('\r\n') ? '\r\n' : '\n');
        if (!src.includes(from)) {
          results.set(m, 'SKIP  ');
          continue;
        }
        writeFileSync(file, src.replace(from, m.to));
        const code = await runTests(dir, m.tests ?? spec.tests);
        writeFileSync(file, src);
        results.set(m, code !== 0 ? 'CAUGHT' : 'MISSED');
      }
    }),
  );
  for (const m of mutations) {
    const r = results.get(m);
    if (r !== 'CAUGHT') missed++;
    console.log(`${r}  ${m.name}${r !== 'CAUGHT' && m.note ? ` — ${m.note}` : ''}${r === 'SKIP  ' ? ' (text not found)' : ''}`);
  }
  console.log(`${mutations.length - missed}/${mutations.length} caught in ${Math.round((Date.now() - started) / 1000)}s (${copies.length} parallel)`);
} finally {
  for (const dir of copies) removeCopy(dir);
}
process.exitCode = missed ? 1 : 0;
