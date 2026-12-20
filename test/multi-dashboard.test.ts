import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

// Exercise the actual dashboard functions without layout, screenshots or a browser.
function dashboard() {
  class Element {
    children: Element[] = [];
    text = '';
    attrs: Record<string, string> = {};
    dataset = {};
    style = {setProperty() {}};
    classList = {toggle() {}};
    clientWidth = 640;
    get textContent(): string { return this.text + this.children.map(n => n.textContent).join(''); }
    set textContent(v: string) { this.text = v; this.children = []; }
    append(...kids: Element[]) { this.children.push(...kids); }
    replaceChildren(...kids: Element[]) { this.text = ''; this.children = kids; }
    setAttribute(k: string, v: string) { this.attrs[k] = v; }
    addEventListener() {}
    querySelectorAll() { return []; }
    querySelector() { return null; }
  }
  const ids: Record<string, Element> = {};
  const document = {
    documentElement:new Element(), addEventListener() {}, querySelector() { return null; },
    querySelectorAll() { return []; }, getElementById(id: string) { return ids[id] ??= new Element(); },
    createElement() { return new Element(); }, createElementNS() { return new Element(); },
    createTextNode(text: string) { const e = new Element(); e.textContent = text; return e; },
  };
  const day = new Date().toLocaleDateString('sv-SE');
  document.getElementById('data').textContent = JSON.stringify({
    dims:{projects:['one','two'],models:['claude-model','codex-model','agy-model']},
    daily:[[day,0,0,0,1,100],[day,1,0,1,2,200]],
    otherDaily:[[day,0,1,'codex',300],[day,1,2,'agy',400]],
    projects:[],config:{},limits:{five:null,week:null,samples:0},
    otherLimits:{ts:1,primary:{usedPercent:50,windowMinutes:300,resetsAt:1},secondary:null},
  });
  const template = readFileSync(new URL('../src/report/template.html',import.meta.url),'utf8');
  const code = template.match(/<script>([\s\S]*?)<\/script>/)![1].replace('  update();\n  if (LIVE)', '  globalThis.api = {st, aiRows, renderDaily, renderDay, renderLimits, aiRatio, collaborationCard}; return;\n  if (LIVE)');
  const context: any = {document,Node:Element,location:{protocol:'file:',hash:''},navigator:{language:'en'},URLSearchParams,
    ResizeObserver:class {observe() {}},localStorage:{getItem() {return null;}},addEventListener() {},history:{replaceState() {}},setTimeout,clearTimeout};
  runInNewContext(code,context);
  return {...context.api,ids};
}

test('AI chart table and drilldown show tokens and preserve project/model filters', () => {
  const d = dashboard(); d.st.stack = 'ai'; d.st.dailyTable = true;
  assert.equal(d.aiRows().reduce((n: number,r: any) => n+r[5],0),1000);
  d.renderDaily([]);
  assert.ok(d.ids.dailyTable.textContent.includes('1.0K'));
  assert.ok(!d.ids.dailyTable.textContent.includes('$'));
  d.st.project = 'one';
  assert.equal(d.aiRows().reduce((n: number,r: any) => n+r[5],0),400);
  d.st.model = 'codex-model';
  assert.equal(d.aiRows().length,1);
  d.st.day = d.aiRows()[0][0]; d.renderDay([]);
  assert.ok(d.ids.dayDetail.textContent.includes('codex'));
  assert.ok(d.ids.dayDetail.textContent.includes('—'));
  assert.ok(!d.ids.dayDetail.textContent.includes('$300'));
  d.st.model = 'all'; d.st.project = 'all'; d.st.imported = false;
  assert.equal(d.aiRows().reduce((n: number,r: any) => n+r[5],0),800);
});

test('Codex dashboard expiry is translated; item shares and cohorts expose numeric evidence', () => {
  const d = dashboard();
  for (const [lang,expired] of [['en','expired'],['ko','만료']]) {
    d.st.lang = lang; d.renderLimits();
    assert.ok(d.ids.limits.textContent.includes(expired));
    assert.ok(d.ids.limits.textContent.includes('50%'));
  }
  const ratio = d.aiRatio({claude:25,codex:75,agy:0});
  assert.ok(ratio.attrs['aria-label'].includes('codex: 75 (75.0%)'));
  assert.equal(d.collaborationCard({collaboration:{claude:null,multi:null}}).length,0);
  assert.ok(d.collaborationCard({collaboration:{multi:{tokensPerPoint:50,leadDays:2,samples:3}}})[0].textContent.includes('n=3'));
});
