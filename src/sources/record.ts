// Wrap a command without persisting its arguments or output.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import * as path from 'node:path';
import { dataDir } from '../cache.ts';
import { loadConfig } from '../config.ts';
import { otherRepo, type OtherRecord, type OtherUsage } from './codex.ts';

const names: Record<keyof OtherUsage, string[]> = {
  input: ['promptTokenCount', 'prompt_tokens', 'input_tokens', 'inputTokens'],
  output: ['candidatesTokenCount', 'output_tokens', 'outputTokens', 'completion_tokens'],
  // agy --output-format json (2026-12): usage { input_tokens, output_tokens, thinking_tokens, cache_read_tokens, total_tokens }
  cachedInput: ['cachedContentTokenCount', 'cached_tokens', 'cachedInputTokens', 'cache_read_tokens'],
  reasoning: ['thoughtsTokenCount', 'reasoning_tokens', 'thinking_tokens'],
  cacheWrite: ['cache_write_input_tokens', 'cacheWriteInputTokens'],
};

export function extractUsage(stdout: string): { usage: OtherUsage; model: string } | null {
  let values: unknown[];
  try { values = [JSON.parse(stdout)]; } catch {
    values = stdout.split(/\r?\n/).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
  }
  const usage: OtherUsage = { input: 0, output: 0, cachedInput: 0, cacheWrite: 0, reasoning: 0 };
  const models = new Set<string>();
  let found = false;
  const walk = (v: any, covered = new Set<keyof OtherUsage>()) => {
    if (!v || typeof v !== 'object') return;
    for (const k of ['model', 'modelVersion']) if (typeof v[k] === 'string') models.add(v[k]);
    const next = new Set(covered);
    for (const k of Object.keys(names) as (keyof OtherUsage)[]) {
      const n = names[k].map(name => v[name]).find(x => typeof x === 'number' && Number.isFinite(x) && x >= 0);
      if (n !== undefined) {
        if (!covered.has(k)) { usage[k] += n; found = true; }
        next.add(k);
      }
    }
    // A summary on an ancestor owns that field; siblings can describe separate calls.
    for (const child of Object.values(v)) if (child && typeof child === 'object') walk(child, next);
  };
  for (const v of values) walk(v);
  return found ? { usage, model: [...models].sort().join(', ') || 'agy-unknown' } : null;
}

function modelArg(args: string[]): string | null {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--') break;
    if (args[i] === '--model') return args[i + 1] ?? null;
    if (args[i].startsWith('--model=')) return args[i].slice(8);
  }
  return null;
}

export interface RecordedRun {
  ts: number;
  provider: 'agy' | 'other';
  executable: string;
  model: string;
  cwd: string;
  repo: string | null;
  usage: OtherUsage;
}

export function executableOnWindows(command: string, absolutePathOnly = false): string {
  // PATH only, like spawn without a shell: searching the current folder first would let a repo-local agy.cmd hijack the call.
  const dirs = /[\\/]/.test(command) ? [''] : (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const extensions = path.extname(command) ? [''] : (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';');
  for (const dir of dirs.filter(dir => !absolutePathOnly || path.isAbsolute(dir))) for (const ext of extensions) {
    const candidate = path.resolve(dir, command + ext.toLowerCase());
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return command;
}

// cmd.exe parses metacharacters even inside quoted arguments. Escape each parsing
// layer (the command line and the batch shim) and preserve backslashes before quotes.
const meta = /([()%!^"<>&|;, *?])/g;
export function batchArgument(value: string): string {
  const quoted = '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1') + '"';
  return quoted.replace(meta, '^$1').replace(meta, '^$1');
}

export async function recordCommand(argv: string[]): Promise<number> {
  if (!argv.length) throw new Error('usage: scopeburn record -- <command...>');
  const [command, ...args] = argv;
  const executable = process.platform === 'win32' ? executableOnWindows(command) : command;
  const batch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(executable);
  // cmd.exe ends a command at a line break, so a newline in an argument could start a second command: refuse.
  if (batch && [executable, ...args].some((a) => /[\r\n\0]/.test(a))) throw new Error('scopeburn record: arguments with line breaks cannot be passed to a .cmd/.bat command');
  if (batch && /["%]/.test(executable)) throw new Error('scopeburn record: unsupported characters in the command path');
  const child = batch
    ? spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/v:off', '/c', `""${executable}" ${args.map(batchArgument).join(' ')}"`], { stdio: ['inherit', 'pipe', 'inherit'], windowsVerbatimArguments: true })
    : spawn(executable, args, { stdio: ['inherit', 'pipe', 'inherit'], shell: false });
  const chunks: Buffer[] = [];
  let waiting = false;
  // A closed downstream pipe (EPIPE) must not kill the wrapped command or lose its usage.
  let downstream = true;
  process.stdout.on('error', () => { downstream = false; child.stdout!.resume(); });
  child.stdout!.on('data', (chunk: Buffer) => {
    chunks.push(chunk);
    if (downstream && !process.stdout.write(chunk) && !waiting) {
      waiting = true;
      child.stdout!.pause();
      process.stdout.once('drain', () => { waiting = false; child.stdout!.resume(); });
    }
  });
  const status = await new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve(code ?? (signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 1)));
  });
  const extracted = extractUsage(Buffer.concat(chunks).toString('utf8'));
  if (!extracted) process.stderr.write('scopeburn record: no token usage found in output\n');
  else {
    const cwd = process.cwd();
    const name = path.basename(command).toLowerCase();
    const run: RecordedRun = {
      ts: Date.now(), provider: /^(?:agy|gemini)(?:[-.].*)?$/.test(name) ? 'agy' : 'other', executable: path.basename(command),
      ...extracted, cwd, repo: otherRepo(cwd, loadConfig().aliases ?? {}),
      // agy's JSON has no model field: keep only the --model value from the arguments (nothing else from them is stored).
      ...(extracted.model.endsWith('-unknown') && modelArg(args) ? { model: modelArg(args)! } : {}),
    };
    try {
      mkdirSync(dataDir(), { recursive: true });
      appendFileSync(path.join(dataDir(), 'runs-other.jsonl'), JSON.stringify(run) + '\n');
    } catch {
      process.stderr.write('scopeburn record: could not save token usage\n');
    }
  }
  return status;
}

export function readRecordedRuns(): OtherRecord[] {
  let text: string;
  try { text = readFileSync(path.join(dataDir(), 'runs-other.jsonl'), 'utf8'); } catch { return []; }
  return text.split(/\r?\n/).flatMap((line, i) => {
    try {
      const r: RecordedRun = JSON.parse(line);
      if (r.provider !== 'agy' || !Number.isFinite(r.ts) || !r.usage) return [];
      return [{ provider: 'agy' as const, key: `record:${i}`, ts: r.ts, model: r.model, session: `record:${i}`, repo: r.repo, role: null, usage: r.usage }];
    } catch { return []; }
  });
}
