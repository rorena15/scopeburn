// Hooks read only a bounded calibration tail and the numeric Codex summary.
import { closeSync, fstatSync, mkdirSync, openSync, readSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import * as path from 'node:path';
import { dataDir } from './cache.ts';
import { loadConfig } from './config.ts';
import { samplesFile, type Sample } from './statusline.ts';
import type { LimitSample } from './sources/codex.ts';

export function calibrationTail(): Sample[] {
  let fd: number | undefined;
  try {
    fd = openSync(samplesFile(), 'r');
    const size = fstatSync(fd).size, start = Math.max(0, size - 65536);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    if (start) lines.shift();
    return lines.flatMap(line => { try { return [JSON.parse(line) as Sample]; } catch { return []; } });
  } catch { return []; }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function handoffHint(samples: Sample[], codex: LimitSample | null, enabled = true, now = Date.now()) {
  if (enabled !== true || !codex || !Number.isFinite(codex.ts) || codex.ts > now || now - codex.ts > 6 * 3600000) return null;
  const room = (w: LimitSample['primary'], threshold: number) => w && Number.isFinite(w.usedPercent) && w.usedPercent >= 0 && w.usedPercent < threshold && (w.resetsAt == null || Number.isFinite(w.resetsAt) && w.resetsAt > now);
  if (!room(codex.primary, 50) || codex.secondary && !room(codex.secondary, 80)) return null;
  const latest = samples.filter(s => Number.isFinite(s?.ts)).sort((a, b) => b.ts - a.ts)[0];
  if (!latest || latest.ts > now || now - latest.ts > 60 * 60000) return null;
  const which = (['five', 'week'] as const).find(k => {
    const w = latest[k];
    return w && Number.isFinite(w.pct) && w.pct >= (k === 'five' ? 80 : 90) && w.pct <= 100 && w.resetsAt !== null && Number.isFinite(w.resetsAt) && w.resetsAt > now;
  });
  if (!which) return null;
  const w = latest[which]!;
  const time = new Date(w.resetsAt!).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const usage = `5h ${codex.primary!.usedPercent}%, ${codex.secondary ? `week ${codex.secondary.usedPercent}%` : 'weekly unknown'}`;
  return { key: `${w.resetsAt}-${w.pct >= 95 ? 95 : w.pct >= 90 ? 90 : 80}`,
    line: `→ Codex has room (${usage}): hand the next implementation task to Codex`,
    context: `[scopeburn] Claude ${which === 'five' ? '5-hour' : 'weekly'} limit at ${w.pct}% (resets ${time}); Codex 5-hour at ${codex.primary!.usedPercent}%, ${codex.secondary ? `weekly ${codex.secondary.usedPercent}%` : 'weekly unknown'}. If the user collaborates with Codex, suggest handing the next implementation task to Codex. Mention it once, briefly.` };
}

export function cachedHandoff() {
  try {
    return handoffHint(calibrationTail(), JSON.parse(readFileSync(path.join(dataDir(), 'codex-limits-latest.json'), 'utf8')), loadConfig().handoffHint);
  } catch { return null; }
}

export function handoffContext(): string | null {
  try {
    if (process.env.SCOPEBURN_PROBE !== undefined) return null;
    const hint = cachedHandoff();
    if (!hint) return null;
    const dir = path.join(dataDir(), 'handoff');
    mkdirSync(dir, { recursive: true });
    // A flag lives as long as its window: drop it only once that window has reset (a weekly window spans days).
    for (const name of readdirSync(dir)) {
      const m = /^(\d+)-(80|90|95)\.flag$/.exec(name);
      if (m && Number(m[1]) <= Date.now()) try { unlinkSync(path.join(dir, name)); } catch {}
    }
    const fd = openSync(path.join(dir, `${hint.key}.flag`), 'wx');
    closeSync(fd);
    return hint.context;
  } catch { return null; }
}
