#!/usr/bin/env node
// Mutation check: break one line at a time and confirm the tests notice.
// Usage: node dev/mutate.mjs dev/mutations/<name>.json [git-ref]
// The JSON holds { "tests": ["test/x.test.ts"], "mutations": [{ "name", "file", "from", "to" }] }.
// It runs in a throwaway detached worktree of the ref (default HEAD), so the working copy is never touched.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const [specFile, ref = 'HEAD'] = process.argv.slice(2);
if (!specFile) {
  console.error('usage: node dev/mutate.mjs dev/mutations/<name>.json [git-ref]');
  process.exit(2);
}
const spec = JSON.parse(readFileSync(path.resolve(specFile), 'utf8'));
const dir = mkdtempSync(path.join(os.tmpdir(), 'scopeburn-mutate-'));
const git = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' });
const add = git('worktree', 'add', '--detach', dir, ref);
if (add.status) {
  console.error(add.stderr);
  process.exit(2);
}
let missed = 0;
try {
  if (existsSync(path.join(root, 'node_modules'))) cpSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), { recursive: true });
  const run = () =>
    spawnSync(process.execPath, ['--experimental-loader', './scripts/test-loader.mjs', '--test', ...spec.tests], { cwd: dir, encoding: 'utf8', timeout: 300_000 });
  const base = run();
  if (base.status !== 0) {
    console.error('tests fail before any mutation; fix them first');
    console.error(base.stdout.slice(-2000));
    process.exit(2);
  }
  for (const m of spec.mutations) {
    const file = path.join(dir, m.file);
    const src = readFileSync(file, 'utf8');
    const from = m.from.replace(/\n/g, src.includes('\r\n') ? '\r\n' : '\n');
    if (!src.includes(from)) {
      console.log(`SKIP    ${m.name} (text not found)`);
      missed++;
      continue;
    }
    writeFileSync(file, src.replace(from, m.to));
    const r = run();
    writeFileSync(file, src);
    const caught = r.status !== 0;
    if (!caught) missed++;
    console.log(`${caught ? 'CAUGHT' : 'MISSED'}  ${m.name}${!caught && m.note ? ` — ${m.note}` : ''}`);
  }
  console.log(`${spec.mutations.length - missed}/${spec.mutations.length} caught`);
} finally {
  git('worktree', 'remove', '--force', dir);
  rmSync(dir, { recursive: true, force: true });
}
process.exitCode = missed ? 1 : 0;
