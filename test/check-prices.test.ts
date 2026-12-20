import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { comparePrices, parsePrices } from '../scripts/check-prices.mjs';
import type { PriceTable } from '../src/prices.ts';

const markdown = `
| Model | Base Input Tokens | 5m Cache Writes | 1h Cache Writes | Cache Hits & Refreshes | Output Tokens |
| :--- | ---: | ---: | ---: | ---: | ---: |
| **Claude Sonnet 4.5** | $3 / MTok | $3.75 / MTok | $6 / MTok | $0.30 / MTok | $15 / MTok |
| [Claude Haiku 3.5](https://example.invalid/model) | $0.80 | $1 | $1.60 | $0.08 | $4 |
`;
const rates = { input: 3, output: 15, write5m: 3.75, write1h: 6, read: 0.3 };
const html = `<table class="prices"><thead><tr>
<th>Model</th><th>Output</th><th>Cache read</th><th>Cache write (1 hour)</th><th>Input</th><th>Cache write (5 minutes)</th>
</tr></thead><tbody><tr><td><a>Claude Sonnet 4.5</a></td><td>$15/MTok</td><td>$0.3&nbsp;/&nbsp;MTok</td><td>$6</td><td>&#36;3</td><td><strong>$3.75</strong></td></tr></tbody></table>`;

function table(): PriceTable {
  return { source: 'https://example.invalid', checked: '2026-01-01', webSearchPerRequest: 0.01, usGeoMultiplier: 1.1,
    models: { 'claude-sonnet-4-5': { ...rates, fastMultiplier: 2, longPrompt: { ...rates, input: 6, overTokens: 200000 } },
      'claude-old-1': { ...rates } } };
}

test('parses Markdown token prices using header order and model IDs', () => {
  const parsed = parsePrices(markdown);
  assert.deepEqual(parsed['claude-sonnet-4-5'], rates);
  assert.deepEqual(parsed['claude-3-5-haiku'], { input: 0.8, output: 4, write5m: 1, write1h: 1.6, read: 0.08 });
});

test('parses HTML tables with markup, entities and reordered columns', () => {
  assert.deepEqual(parsePrices(html), { 'claude-sonnet-4-5': rates });
});

test('rejects incomplete tables, rows and ambiguous tier prices', () => {
  assert.deepEqual(parsePrices('<p>No pricing table</p>'), {});
  assert.deepEqual(parsePrices('| Model | Input | Output |\n| Claude Sonnet 4.5 | $3 | $15 |'), {});
  assert.deepEqual(parsePrices(html.replace('$15/MTok', '$15 / $30')), {});
  assert.deepEqual(parsePrices(html.replace('$15/MTok', 'N/A')), {});
  assert.deepEqual(parsePrices(html.replace('Claude Sonnet 4.5', 'Claude Sonnet 4.5 (>200K)')), {});
  assert.deepEqual(parsePrices(`<script>${html}</script>`), {});
});

test('long-prompt tier rows on the live docs page are skipped, base rows and <sup> notes kept', () => {
  const page = `
| Model | Base input tokens | 5m cache writes | 1h cache writes | Cache hits and refreshes | Output tokens |
| :---- | :---- | :---- | :---- | :---- | :---- |
| Claude Opus 5.5 | $4 / MTok | $5 / MTok | $8 / MTok | $0.20 / MTok<sup>2</sup> | $20 / MTok |
| Claude Mythos 5.2 ([limited availability](https://example.invalid)) | $8 / MTok | $10 / MTok | $16 / MTok | $0.20 / MTok | $40 / MTok |
| Claude Haiku 5.5 (for prompts up to 100,000 tokens) | $0.10 / MTok | $0.125 / MTok | $0.20 / MTok | $0.01 / MTok | $0.50 / MTok |
| Claude Haiku 5.5 (for prompts over 100,000 tokens) | $0.50 / MTok | $0.625 / MTok | $1 / MTok | $0.05 / MTok | $2.50 / MTok |
`;
  const parsed = parsePrices(page);
  assert.deepEqual(parsed['claude-opus-5-5'], { input: 4, output: 20, write5m: 5, write1h: 8, read: 0.2 });
  assert.deepEqual(parsed['claude-mythos-5-2'], { input: 8, output: 40, write5m: 10, write1h: 16, read: 0.2 });
  assert.deepEqual(parsed['claude-haiku-5-5'], { input: 0.1, output: 0.5, write5m: 0.125, write1h: 0.2, read: 0.01 });
});

test('conflicting duplicate model rates fail instead of choosing a tier', () => {
  assert.throws(() => parsePrices(html + html.replace('&#36;3', '$6')), /parse-failed.*conflicting/);
  assert.deepEqual(parsePrices(html + html), { 'claude-sonnet-4-5': rates });
});

test('coverage guard counts existing models, not unrelated new models', () => {
  const original = table();
  const before = structuredClone(original);
  assert.throws(() => comparePrices(original, {}, '2026-02-01'), /parse-failed/);
  assert.throws(() => comparePrices(original, { 'claude-new-1': rates, 'claude-new-2': rates }, '2026-02-01'), /parse-failed/);
  original.models['claude-old-2'] = { ...rates };
  assert.throws(() => comparePrices(original, { 'claude-sonnet-4-5': rates }, '2026-02-01'), /parse-failed/);
  delete original.models['claude-old-2'];
  assert.deepEqual(original, before);
});

test('unchanged prices preserve checked date and report missing models without removing them', () => {
  const original = table();
  const result = comparePrices(original, { 'claude-sonnet-4-5': rates }, '2026-02-01');
  assert.equal(result.changed, false);
  assert.deepEqual(result.table, original);
  assert.match(result.summary, /Missing from page \(retained\): claude-old-1/);
});

test('updates changed rates and checked date, adds models and preserves pricing modifiers', () => {
  const original = table();
  const before = structuredClone(original);
  const result = comparePrices(original, { 'claude-sonnet-4-5': { ...rates, input: 4 }, 'claude-haiku-5': rates }, '2026-02-01');
  assert.equal(result.changed, true);
  assert.equal(result.table.checked, '2026-02-01');
  assert.equal(result.table.models['claude-sonnet-4-5'].input, 4);
  assert.equal(result.table.models['claude-sonnet-4-5'].fastMultiplier, 2);
  assert.deepEqual(result.table.models['claude-sonnet-4-5'].longPrompt, original.models['claude-sonnet-4-5'].longPrompt);
  assert.deepEqual(result.table.models['claude-haiku-5'], rates);
  assert.deepEqual(result.table.models['claude-old-1'], original.models['claude-old-1']);
  assert.match(result.summary, /input: \$3 → \$4/);
  assert.match(result.summary, /Added claude-haiku-5/);
  assert.deepEqual(original, before);
});

test('CLI writes only changed prices, publishes summaries and exits 2 without writes on parse failure', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'scopeburn-prices-'));
  try {
    mkdirSync(path.join(dir, 'scripts'));
    mkdirSync(path.join(dir, 'data'));
    const script = path.join(dir, 'scripts', 'check-prices.mjs');
    copyFileSync(new URL('../scripts/check-prices.mjs', import.meta.url), script);
    const file = path.join(dir, 'data', 'prices.json');
    const summary = path.join(dir, 'summary.md');
    const output = path.join(dir, 'output.txt');
    const original = JSON.stringify(table());
    for (const [page, status, changed] of [[html, 0, false], [html.replace('&#36;3', '$4'), 0, true], ['<p>Not a table</p>', 2, false]] as const) {
      writeFileSync(file, original);
      rmSync(summary, { force: true });
      rmSync(output, { force: true });
      const code = `globalThis.fetch = async () => ({ ok: true, text: async () => ${JSON.stringify(page)} }); process.argv[1] = ${JSON.stringify(script)}; await import(${JSON.stringify(pathToFileURL(script).href)});`;
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
        encoding: 'utf8', timeout: 10000, env: { ...process.env, GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: output },
      });
      assert.equal(result.status, status, result.stderr);
      const saved = readFileSync(file, 'utf8');
      if (changed) {
        const updated = JSON.parse(saved);
        assert.equal(updated.models['claude-sonnet-4-5'].input, 4);
        assert.equal(updated.checked, new Date().toISOString().slice(0, 10));
      } else assert.equal(saved, original);
      const message = readFileSync(summary, 'utf8').trim();
      assert.ok((status === 2 ? result.stderr : result.stdout).includes(message));
      if (status === 2) {
        assert.match(message, /^parse-failed:/);
        assert.equal(existsSync(output), false);
      } else assert.equal(readFileSync(output, 'utf8'), `changed=${changed}\n`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
