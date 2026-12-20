// Keep the same TypeScript tests runnable on Node 18 as well as newer Node releases.
import { readFile } from 'node:fs/promises';
import { transform } from 'esbuild';

export async function load(url, context, nextLoad) {
  if (url.endsWith('.json')) {
    return { format: 'module', shortCircuit: true, source: `export default ${await readFile(new URL(url), 'utf8')};` };
  }
  if (url.endsWith('.ts')) {
    const { code } = await transform(await readFile(new URL(url), 'utf8'), { loader: 'ts', format: 'esm', target: 'node18', sourcefile: new URL(url).pathname });
    return { format: 'module', shortCircuit: true, source: code };
  }
  return nextLoad(url, context);
}
