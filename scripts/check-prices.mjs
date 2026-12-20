import { appendFileSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fields = ['input', 'output', 'write5m', 'write1h', 'read'];

function text(cell) {
  // Footnote markers (<sup>2</sup>) would otherwise glue a digit onto the price.
  return cell.replace(/<sup\b[^>]*>[\s\S]*?<\/sup>/gi, '').replace(/<[^>]*>/g, ' ').replace(/&(?:nbsp|#160);/gi, ' ').replace(/&amp;/gi, '&')
    .replace(/&#36;|&dollar;/gi, '$').replace(/[*`]/g, '').replace(/\s+/g, ' ').trim();
}

function modelId(cell) {
  let name = text(cell).toLowerCase().replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  if (/batch|fast|long|[<>≥]|\b\d+k\b/i.test(name)) return null;
  // Long-prompt tiers ("for prompts over 100,000 tokens") live under longPrompt in prices.json; only the base row is compared.
  if (/\bover\b|\babove\b/.test(name)) return null;
  // Availability notes, possibly with nested parentheses: "Claude Opus 4.1 (retired, except on ... (Google managed))".
  name = name.replace(/\s*\(.*$/, '');
  const match = name.match(/^(?:claude[\s-]+)?(?:(3[.-]5)[\s-]+)?(opus|sonnet|haiku|fable|mythos)(?:[\s-]+(\d+(?:[.-]\d+)*))?(?:\s*\([^)]*\))?\s*$/);
  if (!match || (!match[1] && !match[3])) return null;
  const version = (match[1] ?? match[3]).replaceAll('.', '-');
  return version === '3-5' ? `claude-3-5-${match[2]}` : `claude-${match[2]}-${version}`;
}

function column(cell) {
  const label = text(cell).toLowerCase().replace(/[-_]/g, ' ');
  if (/model/.test(label)) return 'model';
  if (/5\s*(?:m\b|min)/.test(label) && /cache|write/.test(label)) return 'write5m';
  if (/1\s*(?:h\b|hour)|60\s*min/.test(label) && /cache|write/.test(label)) return 'write1h';
  if (/cache/.test(label) && /read|hit|refresh/.test(label)) return 'read';
  if (/output/.test(label)) return 'output';
  if (/input/.test(label) && !/cache/.test(label)) return 'input';
  return null;
}

function rate(cell) {
  // Reject ranges and multiple prices instead of silently choosing a tier.
  const value = text(cell).match(/^\$\s*(\d+(?:\.\d+)?)\s*(?:(?:\/|per\s+)\s*(?:MTok|million(?:\s+tokens)?|1M(?:\s+tokens)?))?\s*$/i);
  return value ? Number(value[1]) : null;
}

/** Parse complete standard-rate rows from either HTML or Markdown tables. */
export function parsePrices(page) {
  const tables = [];
  const clean = page.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
  for (const table of clean.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    tables.push([...table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((row) =>
      [...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((cell) => cell[1])));
  }
  let rows = [];
  for (const line of clean.split(/\r?\n/)) {
    if (line.includes('|')) {
      rows.push(line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|'));
    } else if (rows.length) {
      tables.push(rows);
      rows = [];
    }
  }
  if (rows.length) tables.push(rows);
  const models = {};
  for (const table of tables) {
    let columns = [];
    for (const row of table) {
      const header = row.map(column);
      if (header.includes('model') && fields.every((field) => header.includes(field))) {
        columns = header;
        continue;
      }
      if (!columns.length) continue;
      const id = modelId(row[columns.indexOf('model')] ?? '');
      if (!id) continue;
      const values = Object.fromEntries(fields.map((field) => [field, rate(row[columns.indexOf(field)] ?? '')]));
      if (Object.values(values).some((value) => value === null || !Number.isFinite(value))) continue;
      if (models[id] && fields.some((field) => models[id][field] !== values[field])) {
        throw new Error(`parse-failed: conflicting prices for ${id}`);
      }
      models[id] = values;
    }
  }
  return models;
}

/** Plan an update without mutating the existing table, including on parse failure. */
export function comparePrices(table, parsed, date) {
  const known = Object.keys(table.models);
  const found = known.filter((id) => parsed[id]);
  if (!Object.keys(parsed).length || found.length < known.length / 2) {
    throw new Error(`parse-failed: found ${found.length}/${known.length} existing models`);
  }
  const next = structuredClone(table);
  const changes = [];
  for (const [id, rates] of Object.entries(parsed)) {
    if (!next.models[id]) {
      next.models[id] = { ...rates };
      changes.push(`- Added ${id}: ${fields.map((field) => `${field}=$${rates[field]}`).join(', ')}`);
      continue;
    }
    for (const field of fields) {
      if (next.models[id][field] !== rates[field]) {
        changes.push(`- ${id} ${field}: $${next.models[id][field]} → $${rates[field]}`);
        next.models[id][field] = rates[field];
      }
    }
  }
  const missing = known.filter((id) => !parsed[id]);
  const changed = changes.length > 0;
  if (changed) next.checked = date;
  const summary = [changed ? 'Model price changes (USD per million tokens):' : 'No model price changes.', ...changes,
    ...missing.map((id) => `- Missing from page (retained): ${id}`)].join('\n') + '\n';
  return { changed, table: next, summary };
}

/** One line per model, like the hand-written file, so an automatic PR diff shows only the models that changed. */
export function formatTable(table) {
  const { models, ...head } = table;
  const top = Object.entries(head).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`);
  const rows = Object.entries(models).map(([id, r]) => `    ${JSON.stringify(id)}: ${JSON.stringify(r).replace(/":/g, '": ').replace(/,"/g, ', "')}`);
  return `{\n${top.join(',\n')},\n  "models": {\n${rows.join(',\n')}\n  }\n}\n`;
}

export async function checkPrices() {
  const file = new URL('../data/prices.json', import.meta.url);
  const table = JSON.parse(readFileSync(file, 'utf8'));
  let result;
  try {
    // The docs serve a Markdown copy at <page>.md with plain tables; the HTML page is the fallback.
    let page = null;
    for (const url of [`${table.source}.md`, table.source]) {
      const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (response.ok) {
        page = await response.text();
        break;
      }
    }
    if (page == null) throw new Error('HTTP error for both the .md and HTML pricing page');
    result = comparePrices(table, parsePrices(page), new Date().toISOString().slice(0, 10));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const summary = `${message.startsWith('parse-failed:') ? message : `parse-failed: ${message}`}\n`;
    console.error(summary.trim());
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
    return 2;
  }
  console.log(result.summary.trim());
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, result.summary);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${result.changed}\n`);
  if (result.changed) writeFileSync(file, formatTable(result.table));
  return 0;
}

// realpath on both sides: on macOS the temp dir /var is a symlink to /private/var, so the plain paths differ.
const real = (p) => { try { return realpathSync(p); } catch { return path.resolve(p); } };
if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  process.exitCode = await checkPrices();
}
