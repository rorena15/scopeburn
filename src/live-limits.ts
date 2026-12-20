// Opt-in quota sampling through the user's CLI; never read credentials or call an API.
import { spawn } from 'node:child_process';
import { accessSync, constants as fsConstants, closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { createInterface as lines } from 'node:readline';
import { dataDir } from './cache.ts';
import { handoffContext } from './handoff.ts';
import { refreshCodexLimits } from './sources/codex.ts';
import { loadConfig } from './config.ts';
import { appendSample, settingsPath, stableCli, toEpochMs, writeJsonPreservingIndent, type Window } from './statusline.ts';
import { batchArgument, executableOnWindows } from './sources/record.ts';

export const LIVE_NOTICE = `Live limits (off by default)
When you send a prompt in Claude Code, at most once every 30 minutes, scopeburn
runs your own \`claude\` CLI in the background with one short message to Haiku
("Reply with the single word: ok") and records the 5-hour and weekly usage that
Claude Code reports back.
- This uses a small amount of your Claude quota, and that message goes to
  Anthropic like any Claude Code prompt.
- scopeburn never reads your login token and makes no network requests itself.
- Turn it off any time: scopeburn config --live-limits off`;

export async function liveConsent(yes: boolean): Promise<boolean> {
  process.stderr.write(LIVE_NOTICE + '\n');
  if (!process.stdin.isTTY) return yes;
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try { return await rl.question('Type "yes" to agree:') === 'yes'; }
  finally { rl.close(); }
}

export function liveEnabled(): boolean {
  const cfg = loadConfig();
  return cfg.liveLimits === true && cfg.liveLimitsConsent?.version === 1;
}

const isLive = (h: any) => typeof h?.command === 'string' && /scopeburn/.test(h.command) && /hook live$/.test(h.command);

export function installLiveHook() {
  const file = settingsPath();
  const original = existsSync(file) ? readFileSync(file, 'utf8') : '{}';
  const settings = JSON.parse(original);
  const dst = stableCli();
  mkdirSync(path.dirname(dst), { recursive: true });
  const src = path.resolve(process.argv[1]);
  if (src !== dst) copyFileSync(src, dst);
  settings.hooks ??= {};
  const list: any[] = settings.hooks.UserPromptSubmit ?? [];
  settings.hooks.UserPromptSubmit = list.map(g => ({ ...g, hooks: (g.hooks ?? []).filter((h: any) => !isLive(h)) })).filter(g => g.hooks.length);
  settings.hooks.UserPromptSubmit.push({ hooks: [{ type: 'command', command: `node "${dst}" hook live`, timeout: 5 }] });
  mkdirSync(path.dirname(file), { recursive: true });
  writeJsonPreservingIndent(file, original, settings);
}

export function uninstallLiveHook() {
  const file = settingsPath();
  if (!existsSync(file)) return;
  const original = readFileSync(file, 'utf8');
  const settings = JSON.parse(original);
  const list: any[] | undefined = settings.hooks?.UserPromptSubmit;
  if (!list) return;
  settings.hooks.UserPromptSubmit = list.map(g => ({ ...g, hooks: (g.hooks ?? []).filter((h: any) => !isLive(h)) })).filter(g => g.hooks.length);
  if (!settings.hooks.UserPromptSubmit.length) delete settings.hooks.UserPromptSubmit;
  if (!Object.keys(settings.hooks).length) delete settings.hooks;
  writeJsonPreservingIndent(file, original, settings);
}

type Result = 'ok' | 'no-claude' | 'no-limits' | 'timeout' | 'error';
interface State { lastAttempt?: number; lastResult?: Result; lastResultAt?: number }
const stateFile = () => path.join(dataDir(), 'live-limits-state.json');
const lockFile = () => path.join(dataDir(), 'live-limits.lock');
function readState(): State {
  try { return JSON.parse(readFileSync(stateFile(), 'utf8')) ?? {}; } catch { return {}; }
}
function state(update: State) {
  mkdirSync(dataDir(), { recursive: true });
  writeJsonPreservingIndent(stateFile(), '{}', { ...readState(), ...update });
}

export async function liveHookMain() {
  try {
    // Discard rather than accumulate the prompt. Nothing from stdin is stored.
    for await (const _ of process.stdin) {}
    const ctx = handoffContext();
    if (ctx) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: ctx } }));
    if (process.env.SCOPEBURN_PROBE !== undefined || !liveEnabled()) return;
    const now = Date.now();
    if (now - (readState().lastAttempt ?? 0) < 30 * 60_000) return;
    mkdirSync(dataDir(), { recursive: true });
    try { if (now - statSync(lockFile()).mtimeMs > 2 * 60_000) unlinkSync(lockFile()); } catch {}
    let fd: number;
    try { fd = openSync(lockFile(), 'wx'); } catch { return; }
    try {
      if (now - (readState().lastAttempt ?? 0) < 30 * 60_000) return;
      state({ lastAttempt: now });
      const child = spawn(process.execPath, [stableCli(), 'limits-probe'], { detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', () => {});
      child.unref();
    } finally { closeSync(fd); unlinkSync(lockFile()); }
  } catch {} // never break the user's prompt
}

function claudeExecutable(): string | null {
  if (process.platform === 'win32') {
    const executable = executableOnWindows('claude', true);
    return path.isAbsolute(executable) ? executable : null;
  }
  for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    if (!path.isAbsolute(dir)) continue;
    const candidate = path.join(dir, 'claude');
    try { if (statSync(candidate).isFile()) { accessSync(candidate, fsConstants.X_OK); return candidate; } } catch {}
  }
  return null;
}

function readWindow(w: any): Window | null {
  if (typeof w?.utilization !== 'number' || !Number.isFinite(w.utilization) || w.utilization < 0 || w.utilization > 1) return null;
  return { pct: Math.round(w.utilization * 1000) / 10, resetsAt: toEpochMs(w.resetsAt) };
}

/** timeoutMs is injectable for tests; the CLI always uses 90 seconds. */
export async function limitsProbe(timeoutMs = 90_000) {
  try {
    if (!liveEnabled()) return;
    await refreshCodexLimits();
    state({ lastAttempt: Date.now() });
    const executable = claudeExecutable();
    if (!executable) { state({ lastResult: 'no-claude', lastResultAt: Date.now() }); return; }
    const args = ['-p', '--model', 'haiku', '--output-format', 'stream-json', '--verbose', '--max-turns', '1', '--no-session-persistence', 'Reply with the single word: ok'];
    const batch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(executable);
    if (batch && (/["%\r\n\0]/.test(executable) || args.some(a => /[\r\n\0]/.test(a)))) throw new Error('unsupported batch path');
    const options = { cwd: dataDir(), env: { ...process.env, SCOPEBURN_PROBE: '1' }, stdio: ['ignore', 'pipe', 'ignore'] as ['ignore', 'pipe', 'ignore'], windowsHide: true };
    const child = batch
      ? spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/v:off', '/c', `""${executable}" ${args.map(batchArgument).join(' ')}"`], { ...options, windowsVerbatimArguments: true })
      : spawn(executable, args, { ...options, shell: false });
    let found = false;
    let timedOut = false;
    const reader = lines({ input: child.stdout! });
    reader.on('line', line => {
      try {
        const event = JSON.parse(line);
        if (event?.type !== 'rate_limit_event' || !liveEnabled()) return;
        const windows = event.rate_limit_info?.unifiedWindows;
        const five = readWindow(windows?.five_hour);
        const week = readWindow(windows?.seven_day);
        if (!five && !week) return;
        appendSample({ ts: Date.now(), session: typeof event.session_id === 'string' ? event.session_id : null, five, week, source: 'probe' });
        found = true;
      } catch {}
    });
    const result = await new Promise<Result>(resolve => {
      const timer = setTimeout(() => {
        timedOut = true;
        if (process.platform === 'win32' && child.pid) {
          const killer = spawn(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
          killer.on('error', () => { child.kill(); });
          killer.once('exit', code => { if (code !== 0) child.kill(); });
          killer.unref();
        } else child.kill('SIGKILL');
        reader.close();
        child.stdout!.destroy();
        child.unref();
        resolve('timeout');
      }, timeoutMs);
      child.once('error', () => { clearTimeout(timer); resolve('error'); });
      child.once('close', code => { clearTimeout(timer); resolve(timedOut ? 'timeout' : code !== 0 ? 'error' : found ? 'ok' : 'no-limits'); });
    });
    state({ lastResult: result, lastResultAt: Date.now() });
  } catch {
    try { state({ lastResult: 'error', lastResultAt: Date.now() }); } catch {}
  }
}
