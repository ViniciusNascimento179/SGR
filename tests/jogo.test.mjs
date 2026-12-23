import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {JSDOM} from 'jsdom';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const code = html.match(/<script>([\s\S]*)<\/script>/)[1];
const fixed = code.replace('today=()=>localDate(new Date())', "today=()=>'2026-12-23'");
assert.notEqual(fixed, code);
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
const plain = value => JSON.parse(JSON.stringify(value));
const task = (id, recurrence, schedule = {}) => ({id, title:'Tarefa ' + id, recurrence, schedule, active:true, created_at:'2026-12-01T12:00:00Z'});
function app(t, tasks, done = []) {
  const dom = new JSDOM(html, {url:'https://sgr.test/', runScripts:'outside-only'});
  t.after(() => dom.window.close());
  const w = dom.window;
  w.structuredClone = structuredClone;
  w.fetch = () => { throw Error('Network is forbidden in these tests'); };
  w.__writes = []; w.__tasks = tasks; w.__done = done;
  w.eval(fixed + `
    db = async (...args) => { window.__writes.push(args); await new Promise(r => setTimeout(r, 2)); if (window.__fail) throw Error('Falhou'); return []; };
    load = async () => render();
    day = today(); session = {user:{id:'u'}}; tasks = window.__tasks;
    for (const [d, id, at] of window.__done) doneLogs.set(d + '/' + id, {title:'Tarefa ' + id, at:(at || d) + 'T15:00:00Z'});
    show('app'); render();
    window.__app = {gameStats, missedTasks, holiday, cents, changeMoney, settleGoal, isDone, historyView, calendarEvents,
      get meta() { return meta; }, set meta(v) { meta = v; }};`);
  return {w, doc:w.document, api:w.__app};
}
const three = [task('a', 'weekday'), task('b', 'weekday'), task('c', 'weekday')];
const full = (...days) => days.flatMap(d => ['a', 'b', 'c'].map(id => [d, id]));

test('two quick clicks are both saved, and a failed save is undone', async t => {
  const a = app(t, three);
  a.doc.getElementById('t-a').click();
  a.doc.getElementById('t-b').click();
  assert.ok(a.doc.getElementById('t-b').checked, 'shown at once');
  await settle();
  assert.deepEqual(a.w.__writes.map(x => x[3].task_key), ['a', 'b']);
  assert.ok(a.doc.getElementById('t-a').checked && a.doc.getElementById('t-b').checked);
  a.w.__fail = true;
  a.doc.getElementById('t-c').click();
  await settle();
  assert.equal(a.doc.getElementById('t-c').checked, false);
  assert.equal(a.doc.getElementById('notice').textContent, 'Falhou');
});

test('streak ignores weekends, holidays and marked days off, but not a missed day', t => {
  // Thursday 17, Monday 21 and Tuesday 22 done; Friday 18 missed.
  const a = app(t, three, full('2026-12-16', '2026-12-17', '2026-12-21', '2026-12-22'));
  assert.equal(a.api.gameStats().streak, 2);
  a.api.meta = {off:['2026-12-18']};
  assert.equal(a.api.gameStats().streak, 4);
  assert.equal(a.api.gameStats().perfect, 4);
  for (const d of ['2026-12-25', '2026-04-03', '2027-03-26', '2026-11-20']) assert.ok(a.api.holiday(d), d);
  assert.equal(a.api.holiday('2026-12-23'), false);
});

test('work marked days later does not rebuild a lost streak and is shown as late', t => {
  const late = full('2026-12-17').map(([d, id]) => [d, id, '2026-12-22']);
  const a = app(t, three, [...full('2026-12-16'), ...late]);
  assert.equal(a.api.gameStats().state('2026-12-17').lit, false);
  assert.equal(a.api.gameStats().state('2026-12-22').lit, true, 'the effort counts on the day it was made');
  const b = app(t, [task('e', 'once', {anchor:'2026-12-18'})], [['2026-12-18', 'e', '2026-12-23']]);
  const view = b.doc.createElement('div');
  b.api.historyView(view);
  assert.match(view.textContent, /Feita em 23\/12\/2026, 5 dias depois/);
});

test('a missed weekly activity stays visible, except before it existed', t => {
  const weekly = task('s', 'weekly', {weekday:1});
  const a = app(t, [weekly, ...three]);
  assert.deepEqual(plain(a.api.missedTasks().map(([x, d]) => [x.id, d])), [['s', '2026-12-21']]);
  const b = app(t, [{...weekly, schedule:{weekday:1, changed_on:'2026-12-22'}}]);
  assert.equal(b.api.missedTasks().length, 0);
  assert.equal(b.api.calendarEvents('2026-12-14').length, 0);
});

test('savings use cents, Brazilian numbers and mark the month when the goal is met', t => {
  const {api} = app(t, []);
  for (const [text, value] of [['35,50', 3550], ['1.250', 125000], ['1.250,75', 125075], ['R$ 800', 80000], ['12.5', 1250]]) assert.equal(api.cents(text), value, text);
  for (const text of ['', 'abc', '-5', '1,234']) assert.ok(Number.isNaN(api.cents(text)), text);
  const m = {goal:10000};
  api.changeMoney(m, 9999); assert.deepEqual(plain(m.won), []);
  api.changeMoney(m, 1); assert.deepEqual(plain(m.won), ['2026-12']);
  assert.equal(m.total, 10000);
});
