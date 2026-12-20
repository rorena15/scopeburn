import { itemValues } from '../itemcost.ts';
import type { ItemTimeline } from '../history.ts';
import { loadCodex, otherTokens, type OtherRecord } from './codex.ts';
import { readRecordedRuns } from './record.ts';

export async function loadOther(noCache = false) {
  const codex = await loadCodex(undefined, noCache);
  return { records: [...codex.records, ...readRecordedRuns()], limits: codex.limits };
}

export function otherItemCosts(repo: string, records: OtherRecord[], tl: ItemTimeline[]) {
  const costs = (provider: OtherRecord['provider']) => itemValues(repo,
    records.filter(r => r.repo === repo && r.provider === provider).map(r => ({ ts: r.ts, usd: 0, tokens: otherTokens(r.usage) })), tl);
  return { codex: costs('codex'), agy: costs('agy') };
}

export interface AITokens { claude: number; codex: number; agy: number }
export interface CohortStats { samples: number; tokensPerPoint: number; leadDays: number | null }
export function collaborationStats(items: { status: string; points: number; leadDays: number | null; aiTokens: AITokens }[]): { claude: CohortStats | null; multi: CohortStats | null } {
  const median = (ns: number[]) => {
    ns.sort((a, b) => a - b);
    const mid = ns.length >> 1;
    return ns.length % 2 ? ns[mid] : (ns[mid - 1] + ns[mid]) / 2;
  };
  const group = (multi: boolean): CohortStats | null => {
    const rows = items.filter(i => i.status === 'done' && i.points > 0 && (multi
      ? Object.values(i.aiTokens).filter(n => n > 0).length >= 2
      : i.aiTokens.claude > 0 && i.aiTokens.codex === 0 && i.aiTokens.agy === 0));
    if (rows.length < 3) return null;
    const leads = rows.flatMap(i => i.leadDays === null ? [] : [i.leadDays]);
    return { samples: rows.length, tokensPerPoint: median(rows.map(i => (i.aiTokens.claude + i.aiTokens.codex + i.aiTokens.agy) / i.points)),
      leadDays: leads.length >= 3 ? median(leads) : null };
  };
  return { claude: group(false), multi: group(true) };
}
