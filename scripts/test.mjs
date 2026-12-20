import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
// Node 18 does not expand test globs on Windows.
const tests = readdirSync(new URL('../test/', import.meta.url)).filter((name) => name.endsWith('.test.ts')).map((name) => `test/${name}`);
const result = spawnSync(process.execPath, ['--experimental-loader', './scripts/test-loader.mjs', '--test', ...tests], { cwd: root, stdio: 'inherit' });
if (result.error) console.error(result.error);
process.exitCode = result.status ?? 1;
