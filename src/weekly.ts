import { estimateCap, windowStatus, type CostIndex } from './limits.ts';
import type { Sample } from './statusline.ts';
import type { ItemTimeline } from './history.ts';
import type { Projection } from './itemcost.ts';

export function weeklyBudget(ix: CostIndex, samples: Sample[], now = Date.now()) {
  const cap = estimateCap(ix, samples, 'week', 2);
  if (!cap) return null;
  const w = windowStatus(ix, samples, 'week', now);
  return { capUsd: cap.median, capSamples: cap.samples,
    remainingPct: w ? Math.max(0, 100 - (w.reportedPct ?? w.spent / cap.median * 100)) : null,
    resetsAt: w?.end ?? null };
}
export type Weekly = ReturnType<typeof weeklyBudget>;

export function weeklyProjection(tl: ItemTimeline[], proj: Projection | null, weekly: Weekly): (Projection & { weekPct?: number; fitsThisWeek?: string[] }) | null {
  if (!proj || !weekly) return proj;
  const open = tl.filter(t => t.item.status === 'open').sort((a, b) => Number(!!b.start) - Number(!!a.start));
  let used = 0;
  const fitsThisWeek: string[] = [];
  if (weekly.remainingPct !== null) for (const t of open) {
    used += t.item.points * proj.usdPerPoint / weekly.capUsd * 100;
    if (used > weekly.remainingPct) break;
    fitsThisWeek.push(t.item.key);
  }
  return { ...proj, weekPct: proj.usd / weekly.capUsd * 100, fitsThisWeek };
}
