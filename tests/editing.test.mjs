import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {JSDOM} from 'jsdom';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const code = html.match(/<script>([\s\S]*)<\/script>/)[1];
function app(t, state = {}) {
  const dom = new JSDOM(html, {url:'https://sgr.test/', runScripts:'outside-only'});
  t.after(() => dom.window.close());
  const w = dom.window;
  w.fetch = () => { throw Error('Network is forbidden in form tests'); };
  w.__writes = [];
  w.__reply = () => [];
  w.eval(code + `
    db = async (...args) => { window.__writes.push(args); return window.__reply(...args); };
    load = async () => render();
    day = '2026-12-04';
    session = {user:{id:'test-user'}};
    window.__app = {render, drafts,
      set tasks(v) { tasks = v; }, set pending(v) { pending = v; },
      set openOnce(v) { openOnce = v; }, set tab(v) { tab = v; }};
  `);
  Object.assign(w.__app, state);
  w.__app.render();
  return {w, doc:w.document, view:w.document.getElementById('view'), api:w.__app, writes:w.__writes};
}
// Values created inside the page belong to another realm; compare them as plain data.
const plain = value => JSON.parse(JSON.stringify(value));
const settle = () => new Promise(resolve => setImmediate(resolve));
const button = (root, text) => [...root.querySelectorAll('button')].find(b => b.textContent === text && !b.hidden);
async function click(root, text) {
  const target = button(root, text);
  assert.ok(target, 'button "' + text + '" is visible');
  target.click();
  await settle();
}
function type(w, input, value) {
  input.value = value;
  input.dispatchEvent(new w.Event('input', {bubbles:true}));
}

test('unsaved notes survive the rebuild that follows another action', async t => {
  const a = app(t, {tab:'Rotina'});
  type(a.w, a.doc.getElementById('notes-text'), 'Ligar para a farmácia');
  assert.match(a.view.textContent, /Alterações não salvas/);
  a.api.render();
  assert.equal(a.doc.getElementById('notes-text').value, 'Ligar para a farmácia');
  assert.match(a.view.textContent, /Alterações não salvas/);
  await click(a.view, 'Salvar anotações');
  const [table, , method, body] = a.writes.at(-1);
  assert.deepEqual([table, method, body.notes], ['sgr_notes', 'POST', 'Ligar para a farmácia']);
  assert.equal(a.api.drafts.size, 0, 'saved notes are no longer a draft');
});

test('an open demand form keeps its text until saved or cancelled', async t => {
  const a = app(t, {tab:'Rotina'});
  await click(a.view, '+ Adicionar demanda');
  type(a.w, a.doc.getElementById('demand-title'), 'Revisar POP');
  a.api.render();
  const title = a.doc.getElementById('demand-title');
  assert.equal(title.closest('form').hidden, false, 'form stays open');
  assert.equal(title.value, 'Revisar POP');
  await click(a.view, 'Cancelar');
  a.api.render();
  assert.equal(a.doc.getElementById('demand-title').closest('form').hidden, true);
  assert.equal(a.doc.getElementById('demand-title').value, '');
});

test('deleting asks for confirmation and reports a refused deletion', async t => {
  const task = {id:'a1', title:'Demanda X', recurrence:'once', active:true, schedule:{anchor:'2026-12-04', time:'09:00'}};
  const a = app(t, {tab:'Atividades', tasks:[task], openOnce:new Set(['a1'])});
  await click(a.view, 'Excluir');
  assert.equal(a.writes.length, 0, 'the first click only asks for confirmation');
  assert.match(a.view.textContent, /excluída definitivamente/);
  await click(a.view, 'Confirmar exclusão');
  assert.deepEqual(plain(a.writes[0].slice(0, 3)), ['sgr_tasks', '?id=eq.a1', 'DELETE']);
  assert.match(a.doc.getElementById('notice').textContent, /Não foi possível excluir/, 'no row deleted is not success');
  a.w.__reply = () => [task];
  await click(a.view, 'Confirmar exclusão');
  assert.equal(a.doc.getElementById('notice').textContent, 'Excluído: Demanda X');
});

test('renaming sends only the new title', async t => {
  const item = {id:'p1', title:'Nome antigo', status:'pending', due_date:'2026-12-05', due_time:'10:00'};
  const a = app(t, {tab:'Pendências', pending:[item]});
  const form = a.view.querySelector('.manage form');
  type(a.w, form.querySelector('input'), '  Nome novo ');
  a.w.__reply = () => [{...item, title:'Nome novo'}];
  form.dispatchEvent(new a.w.SubmitEvent('submit', {bubbles:true, cancelable:true, submitter:form.querySelector('button')}));
  await settle();
  assert.deepEqual(plain(a.writes[0].slice(0, 4)), ['sgr_pending', '?id=eq.p1', 'PATCH', {title:'Nome novo'}]);
  assert.equal(a.doc.getElementById('notice').textContent, 'Nome atualizado.');
});

test('completed items are collapsed and open ones come first by deadline', async t => {
  const pending = [
    {id:'p1', title:'Concluída', status:'done', due_date:'2026-12-01'},
    {id:'p2', title:'Depois', status:'pending', due_date:'2026-12-20'},
    {id:'p3', title:'Antes', status:'waiting', due_date:'2026-12-02'}];
  const a = app(t, {tab:'Pendências', pending});
  const titles = [...a.view.querySelectorAll('section > h2')].map(h => h.textContent);
  assert.deepEqual(titles, ['Nova demanda', 'Antes', 'Depois']);
  const done = [...a.view.querySelectorAll('details')].find(d => d.querySelector('summary').textContent.startsWith('Pendências concluídas'));
  assert.equal(done.open, false);
  assert.match(done.textContent, /Concluída/);

  const tasks = [
    {id:'r1', title:'Safety Huddle', recurrence:'weekday', active:true, schedule:{}},
    {id:'o1', title:'Em aberto', recurrence:'once', active:true, schedule:{anchor:'2026-12-10'}},
    {id:'o2', title:'Já feita', recurrence:'once', active:true, schedule:{anchor:'2026-11-10'}}];
  const b = app(t, {tab:'Atividades', tasks, openOnce:new Set(['o1'])});
  const headings = [...b.view.querySelectorAll('.list-heading')].map(h => h.textContent);
  assert.deepEqual(headings, ['Atividades recorrentes (1)', 'Demandas avulsas (1 em aberto)']);
  const finished = [...b.view.querySelectorAll('details')].find(d => d.querySelector('summary').textContent === 'Demandas concluídas (1)');
  assert.ok(finished && !finished.open);
  assert.match(finished.textContent, /Já feita/);
});
