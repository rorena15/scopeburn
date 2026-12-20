import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

test('weekly simulator, item tooltips and handoff hints render in English and Korean', () => {
  class Element {
    children: Element[] = [];
    text = '';
    attrs: Record<string, string> = {};
    dataset = {};
    style = { setProperty() {} };
    classList = { toggle() {} };
    clientWidth = 640;
    get textContent(): string { return this.text + this.children.map(n => n.textContent).join(''); }
    set textContent(v: string) { this.text = v; this.children = []; }
    append(...kids: Element[]) { this.children.push(...kids); }
    replaceChildren(...kids: Element[]) { this.text = ''; this.children = kids; }
    setAttribute(k: string, v: string) { this.attrs[k] = v; }
    addEventListener() {}
    querySelectorAll(): Element[] { return this.children.flatMap(c => [c, ...c.querySelectorAll()]); }
    querySelector() { return null; }
  }
  const ids: Record<string, Element> = {};
  const document = {
    documentElement: new Element(), addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; },
    getElementById(id: string) { return ids[id] ??= new Element(); },
    createElement() { return new Element(); }, createElementNS() { return new Element(); },
    createTextNode(text: string) { const e = new Element(); e.textContent = text; return e; },
  };
  document.getElementById('data').textContent = JSON.stringify({ dims: { projects: [], models: [] }, daily: [], projects: [], config: {},
    limits: { five: null, week: null, samples: 1 }, weekly: { capUsd: 100, capSamples: 1 },
    handoff: '→ Codex has room (5h 20%, week 12%): hand the next implementation task to Codex' });
  const template = readFileSync(new URL('../src/report/template.html', import.meta.url), 'utf8');
  const code = template.match(/<script>([\s\S]*?)<\/script>/)![1].replace('  update();\n  if (LIVE)', '  globalThis.api = {st, simulator, itemsTable, renderLimits, DATA}; return;\n  if (LIVE)');
  const context: any = { document, Node: Element, location: { protocol: 'file:', hash: '' }, navigator: { language: 'en' }, URLSearchParams,
    ResizeObserver: class { observe() {} }, localStorage: { getItem() { return null; } }, addEventListener() {}, history: { replaceState() {} }, setTimeout, clearTimeout };
  runInNewContext(code, context);
  const d = context.api;
  const project = { usdPerPoint: 10, rateBasis: 'project', spend: { total: 4.1, outside: 0 }, items: [{ key: 'a', title: 'Synthetic', status: 'open', points: 2, usd: 4.1, weekPct: 4.1 as number | null }] };
  for (const [lang, unit, rough, handoff] of [['en', '/ week', 'rough: 1 samples', 'Codex has room'], ['ko', '/ 주', '대략: 표본 1개', 'Codex 한도에 여유가 있어요']]) {
    d.st.lang = lang;
    const sim = d.simulator(project);
    assert.ok(sim.textContent.includes(`≈ 20.0% ${unit}`));
    assert.ok(sim.textContent.includes(rough));
    const table = d.itemsTable(project);
    assert.ok(table.querySelectorAll().some((n: Element) => n.attrs.title?.includes(`≈ 4.1% ${unit}`)));
    d.renderLimits();
    assert.ok(ids.limits.textContent.includes(handoff));
    assert.ok(ids.limits.textContent.includes('5h 20%, week 12%'));
  }
  d.DATA.weekly = null;
  project.items[0].weekPct = null;
  assert.ok(!d.simulator(project).textContent.includes('/ 주'));
});
