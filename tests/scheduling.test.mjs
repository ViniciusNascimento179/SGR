import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {JSDOM} from 'jsdom';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const code = html.match(/<script>([\s\S]*)<\/script>/)[1];
function app(t) {
  const dom = new JSDOM(html, {url:'https://sgr.test/', runScripts:'outside-only'});
  t.after(() => dom.window.close());
  const w = dom.window;
  w.fetch = () => { throw Error('Network is forbidden in form tests'); };
  w.__writes = [];
  w.eval(code + `
    db = async (...args) => { window.__writes.push(args); return []; };
    load = async () => {};
    day = '2026-12-04';
    session = {user:{id:'test-user'}};
    window.__app = {demandEntry, pendingView, activities, timeEditor, timeFields, due};
  `);
  const root = w.document.getElementById('view');
  return {w, root, api:w.__app, writes:w.__writes};
}
async function submit(w, form) {
  form.dispatchEvent(new w.SubmitEvent('submit', {
    bubbles:true, cancelable:true, submitter:form.querySelector('button[type=submit]')
  }));
  await new Promise(resolve => setImmediate(resolve));
}
function fields(form) {
  return {title:form.querySelector('input[type=text]'), date:form.querySelector('input[type=date]'),
    start:form.querySelector('input[type=time]'), end:form.querySelectorAll('input[type=time]')[1]};
}

for (const entry of ['demandEntry', 'pendingView', 'activities']) {
  test(entry + ': requires an explicit date and start time before any write', async t => {
    const a = app(t);
    if (entry === 'demandEntry') a.root.append(a.api.demandEntry());
    else a.api[entry](a.root);
    const form = a.root.querySelector('form');
    form.hidden = false;
    const {title, date, start, end} = fields(form);
    assert.equal(date.value, '', 'does not assume the current day');
    assert.equal(start.value, '', 'does not assume a time');
    assert.equal(date.required, true);
    assert.equal(start.required, true);
    assert.equal(end.required, false);
    title.value = 'Reunião de planejamento';
    start.value = '09:30';
    await submit(a.w, form);
    assert.equal(a.writes.length, 0, 'missing date cannot be saved');
    date.value = '2026-12-14';
    start.value = '';
    await submit(a.w, form);
    assert.equal(a.writes.length, 0, 'missing time cannot be saved');
    start.value = '09:30';
    await submit(a.w, form);
    assert.equal(a.writes.length, 1);
    const [table, , method, body] = a.writes[0];
    assert.equal(method, 'POST');
    if (entry === 'pendingView') {
      assert.equal(table, 'sgr_pending');
      assert.equal(body.due_date, '2026-12-14');
      assert.equal(body.due_time, '09:30');
    } else {
      assert.equal(table, 'sgr_tasks');
      assert.equal(body.recurrence, 'once', 'one occurrence is the initial choice');
      assert.equal(body.schedule.anchor, '2026-12-14');
      assert.equal(body.schedule.time, '09:30');
      assert.equal(a.api.due({...body, active:true}, '2026-12-04'), false);
      assert.equal(a.api.due({...body, active:true}, '2026-12-14'), true);
    }
    if (entry === 'demandEntry') assert.equal(a.w.document.getElementById('day').value, '2026-12-14');
  });
}

test('recurring activity starts on the selected date and preserves older schedules', async t => {
  const a = app(t);
  a.api.activities(a.root);
  const form = a.root.querySelector('form');
  const {title,date,start} = fields(form);
  title.value = 'Reunião semanal';
  date.value = '2026-12-14';
  start.value = '08:10';
  form.querySelector('select').value = 'weekday';
  await submit(a.w, form);
  const body = a.writes[0][3];
  assert.equal(body.schedule.starts_on, '2026-12-14');
  const task = {...body, active:true};
  assert.equal(a.api.due(task, '2026-12-11'), false);
  assert.equal(a.api.due(task, '2026-12-14'), true);
  assert.equal(a.api.due(task, '2026-12-15'), true);
  assert.equal(a.api.due(task, '2026-12-19'), false);
  assert.equal(a.api.due({active:true,recurrence:'weekday',schedule:{}}, '2026-12-11'), true);
});

test('editing a time cannot remove it; midnight and overnight ranges remain valid', async t => {
  const a = app(t), saved = [];
  a.root.append(a.api.timeEditor('08:00', async value => saved.push(value)));
  const form = a.root.querySelector('form'), inputs = form.querySelectorAll('input[type=time]');
  assert.ok(!a.root.textContent.includes('Remover horário'));
  inputs[0].value = '';
  await submit(a.w, form);
  assert.equal(saved.length, 0);
  inputs[0].value = '00:00';
  await submit(a.w, form);
  assert.equal(saved[0], '00:00');
  inputs[0].value = '23:00';
  inputs[1].value = '01:00';
  await submit(a.w, form);
  assert.equal(saved[1], '23:00–01:00');
});
