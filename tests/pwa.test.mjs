import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {JSDOM} from 'jsdom';

const root = new URL('../', import.meta.url);
const html = fs.readFileSync(new URL('index.html', root), 'utf8');
const pwa = fs.readFileSync(new URL('pwa.js', root), 'utf8');
const worker = fs.readFileSync(new URL('sw.js', root), 'utf8');
const site = 'https://viniciusnascimento179.github.io/SGR/';
const settle = () => new Promise(resolve => setImmediate(resolve));

function page(t, options = {}) {
  const dom = new JSDOM(html, {url:site + (options.query || ''), runScripts:'outside-only'});
  t.after(() => dom.window.close());
  const w = dom.window;
  const media = new w.EventTarget();
  media.matches = !!options.standalone;
  w.matchMedia = () => media;
  Object.defineProperty(w.navigator, 'userAgent', {value:options.ua || 'Chrome Android', configurable:true});
  Object.defineProperty(w.navigator, 'onLine', {value:true, configurable:true});
  if (options.ipad) {
    Object.defineProperty(w.navigator, 'platform', {value:'MacIntel'});
    Object.defineProperty(w.navigator, 'maxTouchPoints', {value:5});
  }
  if (options.safariStandalone) w.navigator.standalone = true;
  Object.defineProperty(w, 'isSecureContext', {value:true});
  const registrations = [];
  Object.defineProperty(w.navigator, 'serviceWorker', {value:{register:async (...args) => { registrations.push(args); }}});
  w.eval(pwa);
  return {w, media, registrations, get:id => w.document.getElementById(id)};
}

test('manifest stays in /SGR/, launches without tokens and references correctly sized icons', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('manifest.webmanifest', root), 'utf8'));
  const url = new URL('manifest.webmanifest', site);
  for (const property of ['id', 'scope', 'start_url']) assert.equal(new URL(manifest[property], url).href, site);
  assert.equal(manifest.display, 'standalone');
  for (const size of [192,512]) assert.ok(manifest.icons.some(icon => icon.sizes === `${size}x${size}`));
  assert.ok(manifest.icons.some(icon => icon.purpose === 'maskable'));
  for (const icon of [...manifest.icons, {src:'./icons/apple-touch-icon.png', sizes:'180x180'}]) {
    const image = fs.readFileSync(new URL(icon.src, root));
    assert.equal(image.subarray(1, 4).toString(), 'PNG');
    assert.equal(`${image.readUInt32BE(16)}x${image.readUInt32BE(20)}`, icon.sizes);
  }
  const doc = new JSDOM(html).window.document;
  assert.equal(doc.querySelector('link[rel=manifest]').getAttribute('href'), './manifest.webmanifest');
  assert.ok(doc.querySelector('link[rel=apple-touch-icon]'));
});

test('native install prompt waits for a click, runs once and waits for actual installation', async t => {
  const a = page(t);
  let calls = 0;
  const event = new a.w.Event('beforeinstallprompt', {cancelable:true});
  event.prompt = async () => { calls++; };
  event.userChoice = Promise.resolve({outcome:'accepted'});
  a.w.dispatchEvent(event);
  assert.ok(event.defaultPrevented);
  assert.equal(calls, 0);
  a.get('installApp').click();
  await settle();
  assert.equal(calls, 1);
  assert.equal(a.get('installFeedback').hidden, true, 'accepting a prompt is not installation proof');
  a.get('installApp').click();
  assert.equal(calls, 1, 'a consumed prompt cannot be reused');
  assert.ok(a.get('installDialog').open);
  a.w.dispatchEvent(new a.w.Event('appinstalled'));
  assert.ok(a.get('installApp').hidden);
  assert.equal(a.get('installDialog').open, false);
  assert.match(a.get('installFeedback').textContent, /Brasa instalado/);
});

test('dismissed or failed prompts leave manual instructions usable', async t => {
  for (const fail of [false,true]) {
    const a = page(t);
    const event = new a.w.Event('beforeinstallprompt', {cancelable:true});
    event.prompt = async () => { if (fail) throw Error('Browser denied prompt'); };
    event.userChoice = Promise.resolve({outcome:'dismissed'});
    a.w.dispatchEvent(event);
    a.get('installApp').click();
    await settle();
    assert.equal(a.get('installApp').disabled, false);
    assert.equal(a.get('installFeedback').hidden, true);
    a.get('installApp').click();
    assert.ok(a.get('installDialog').open);
    assert.equal(a.get('installAndroid').hidden, false);
    a.get('closeInstall').click();
    assert.equal(a.get('installDialog').open, false);
    assert.equal(a.w.document.activeElement, a.get('installApp'));
  }
});

test('iPhone and iPad show Safari steps without requiring a native prompt', t => {
  for (const options of [{ua:'iPhone Safari'}, {ua:'Macintosh Safari', ipad:true}]) {
    const a = page(t, options);
    a.get('installApp').click();
    assert.ok(a.get('installDialog').open);
    assert.equal(a.get('installIOS').hidden, false);
    assert.equal(a.get('installAndroid').hidden, true);
    assert.equal(a.get('installDesktop').hidden, true);
    assert.match(a.get('installIOS').textContent, /Compartilhar/);
    assert.match(a.get('installIOS').textContent, /Adicionar à Tela de Início/);
  }
});

test('installed windows hide installation controls, including Safari standalone mode', t => {
  for (const options of [{standalone:true}, {safariStandalone:true}]) {
    const a = page(t, options);
    assert.ok(a.get('installApp').hidden);
  }
  const a = page(t);
  a.get('installApp').click();
  a.media.matches = true;
  a.media.dispatchEvent(new a.w.Event('change'));
  assert.ok(a.get('installApp').hidden);
  assert.equal(a.get('installDialog').open, false);
});

test('connection changes show guidance without discarding current input or login state', t => {
  const a = page(t);
  a.get('email').value = 'unsaved@example.test';
  a.w.sessionStorage.setItem('sgr-session', 'existing-session');
  Object.defineProperty(a.w.navigator, 'onLine', {value:false, configurable:true});
  a.w.dispatchEvent(new a.w.Event('offline'));
  assert.equal(a.get('connectionStatus').hidden, false);
  Object.defineProperty(a.w.navigator, 'onLine', {value:true, configurable:true});
  a.w.dispatchEvent(new a.w.Event('online'));
  assert.equal(a.get('connectionStatus').hidden, true);
  assert.equal(a.get('email').value, 'unsaved@example.test');
  assert.equal(a.w.sessionStorage.getItem('sgr-session'), 'existing-session');
});

test('worker registration stays in /SGR/ and excludes authentication query strings', async t => {
  const a = page(t, {query:'?code=example-recovery-code'});
  a.w.dispatchEvent(new a.w.Event('load'));
  await settle();
  assert.equal(a.registrations.length, 1);
  const [url, options] = a.registrations[0];
  assert.equal(url.href, site + 'sw.js');
  assert.equal(options.scope, '/SGR/');
  assert.equal(options.updateViaCache, 'none');
});

function serviceWorker() {
  const listeners = {};
  const added = [], removed = [], fetched = [], matched = [];
  let fail = false, claimed = 0;
  const cacheName = 'sgr-pwa:/SGR/:offline-v2';
  const offline = new Response('Static offline help');
  const cache = {
    add:async request => added.push(request.url),
    match:async url => { matched.push(url); return offline; }
  };
  vm.runInNewContext(worker, {
    URL, Request, Response,
    self:{registration:{scope:site}, clients:{claim:async () => { claimed++; }}, addEventListener:(name, fn) => { listeners[name] = fn; }},
    caches:{open:async name => {assert.equal(name,cacheName);return cache;},
      keys:async () => [cacheName,'sgr-pwa:/SGR/:offline-v0','painel-qualidade-v1','sgr-pwa:/another-app/:offline-v1'],
      delete:async name => { removed.push(name); return true; }},
    fetch:async (request, options) => {
      fetched.push({request, options});
      if (fail) throw Error('Offline');
      return new Response('Fresh SGR HTML');
    }
  });
  async function lifecycle(name) { let done; listeners[name]({waitUntil:p => { done = p; }}); await done; }
  function request(url, options={}) {
    let response;
    listeners.fetch({request:{url,method:'GET',mode:'navigate',...options},respondWith:p => { response = p; }});
    return response;
  }
  return {added, removed, fetched, matched, lifecycle, request, get claimed(){return claimed;}, offline(){fail=true;}};
}

test('worker stores only the offline page and preserves caches for other apps', async () => {
  const sw = serviceWorker();
  await sw.lifecycle('install');
  assert.deepEqual(sw.added, [site+'offline.html']);
  await sw.lifecycle('activate');
  assert.deepEqual(sw.removed, ['sgr-pwa:/SGR/:offline-v0']);
  assert.equal(sw.claimed, 1);
});

test('worker leaves API calls, writes, assets and other GitHub Pages apps untouched', () => {
  const sw = serviceWorker();
  for (const [url,options] of [
    ['https://example.supabase.co/rest/v1/sgr_tasks', {}],
    [site,{method:'POST'}],
    [site+'pwa.js',{mode:'cors'}],
    ['https://viniciusnascimento179.github.io/painel-qualidade/',{}],
    [site+'icons/icon-192.png',{}]
  ]) assert.equal(sw.request(url,options),undefined);
  assert.equal(sw.fetched.length,0);
  assert.equal(sw.added.length,0);
});

test('navigation uses fresh HTML and falls back offline without caching authentication URLs', async () => {
  const sw = serviceWorker();
  const authURL = site+'?code=example-recovery-code';
  assert.equal(await (await sw.request(authURL)).text(), 'Fresh SGR HTML');
  assert.equal(sw.fetched[0].request.url,authURL);
  assert.equal(sw.fetched[0].options.cache,'no-store');
  sw.offline();
  assert.equal(await (await sw.request(site+'index.html')).text(),'Static offline help');
  assert.deepEqual(sw.matched,[site+'offline.html']);
  assert.equal(sw.added.length,0);
});
