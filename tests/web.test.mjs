// Tests the app in a simulated browser (jsdom): local mode with an own AI key, and cloud mode with a fake Supabase.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JSDOM, ResourceLoader, VirtualConsole } from 'jsdom';

const WEB = new URL('../web/', import.meta.url);
const APP = 'https://app.test/';
const html = readFileSync(new URL('index.html', WEB), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0; const ok = (name) => { n++; console.log('ok', n, name); };
const CHARGE = { records: [{ type: 'charge', date: '2026-12-13', kwh: 38.4, cost: 96.5, currency: 'DKK', location: 'home', soc_start: 30, soc_end: 80 }] };

class Loader extends ResourceLoader {
  constructor(over) { super(); this.over = over; }
  fetch(url) {
    if (!url.startsWith(APP)) return Promise.resolve(Buffer.from(''));
    const name = url.slice(APP.length).split(/[?#]/)[0];
    if (name in this.over) return Promise.resolve(Buffer.from(this.over[name]));
    try { return Promise.resolve(readFileSync(new URL(name, WEB))); } catch (e) { return Promise.resolve(Buffer.from('')); }
  }
}

async function open(over, setup) {
  over = Object.assign({ 'config.js': 'window.TL_CONFIG={};' }, over); // tests never use the real project settings
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => { if (!/Could not load link|not implemented|Could not parse CSS/i.test(e.message)) errors.push(e.message); });
  const dom = new JSDOM(html, {
    url: APP + 'index.html', runScripts: 'dangerously', resources: new Loader(over), pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.scrollTo = () => {}; w.HTMLElement.prototype.scrollIntoView = () => {};
      w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
      w.URL.createObjectURL = () => 'blob:fake'; w.URL.revokeObjectURL = () => {};
      w.confirm = () => true;
      if (!w.Blob.prototype.text) w.Blob.prototype.text = function () { return new Promise((r) => { const fr = new w.FileReader(); fr.onload = () => r(fr.result); fr.readAsText(this); }); };
      w.addEventListener('unhandledrejection', (e) => errors.push('rejection: ' + (e.reason && e.reason.message)));
      w.addEventListener('error', (e) => errors.push('error: ' + e.message));
      if (setup) setup(w);
    },
  });
  const w = dom.window;
  for (let i = 0; i < 100 && !(w.TLAPI && w.document.readyState === 'complete'); i++) await sleep(50);
  await sleep(400);
  return { w, d: w.document, errors };
}
const say = async (d, text, ms = 500) => {
  d.querySelector('[data-act=sheet]').click();
  d.querySelector('#say-text').value = text;
  d.querySelector('[data-act=saysend]').click();
  await sleep(ms);
};

// Fake two-step sign-in (TOTP) for the fake Supabase: right code is 123456.
function fakeMfa(st) {
  const totp = () => st.factors.filter((f) => f.status === 'verified');
  return {
    getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: st.aal, nextLevel: totp().length ? 'aal2' : st.aal }, error: null }),
    listFactors: async () => ({ data: { all: st.factors.slice(), totp: totp() }, error: null }),
    enroll: async () => { const f = { id: 'f' + (st.factors.length + 1), status: 'unverified', factor_type: 'totp' }; st.factors.push(f); return { data: { id: f.id, totp: { qr_code: 'data:image/svg+xml;utf-8,<svg xmlns="http://www.w3.org/2000/svg"/>', secret: 'JBSWY3DPEHPK3PXP' } }, error: null }; },
    challengeAndVerify: async ({ factorId, code }) => {
      if (code !== '123456') return { data: null, error: { message: 'Invalid TOTP code entered' } };
      st.factors.find((f) => f.id === factorId).status = 'verified'; st.aal = 'aal2'; return { data: {}, error: null };
    },
    unenroll: async ({ factorId }) => { st.factors = st.factors.filter((f) => f.id !== factorId); return { data: {}, error: null }; },
  };
}

/* ---------- 1. Local mode (no server): preview without AI, no key fields for users ---------- */
{
  const calls = [];
  const { w, d, errors } = await open({}, (w) => {
    w.fetch = async (url) => { calls.push(url); return new Response('{}', { status: 200 }); };
    w.localStorage.setItem('tldoc:data/users/local/car/items/x1', JSON.stringify({ type: 'charge', date: '2026-12-01', kwh: 20, created: 1 }));
  });
  assert.equal(w.TLAPI.mode, 'local');
  assert.ok(d.getElementById('auth').hidden, 'no sign-in screen in local mode');
  ok('local mode starts without sign-in');

  await say(d, 'зарядил дома 38,4 кВт·ч за 96,5 крон');
  assert.equal(calls.length, 0, 'no AI call from the browser');
  assert.match(d.getElementById('toast').textContent, /сервер|server/i);
  ok('local mode: no AI in the browser, clear “fill in by hand” message');

  w.location.hash = 'car'; await sleep(200);
  assert.equal(d.querySelectorAll('#ai-prov, [id^="ai-k-"], #aiset').length, 0);
  assert.equal(w.localStorage.getItem('tl-ai'), null);
  assert.ok(d.getElementById('adminset').hidden, 'no owner panel in local mode');
  ok('settings have no AI choice and no key fields for users, no owner panel');

  const lang = d.getElementById('lang'); lang.value = 'da'; lang.dispatchEvent(new w.Event('change', { bubbles: true })); await sleep(100);
  assert.equal(d.querySelector('#accset h2').textContent, 'Konto');
  const vis = d.body.cloneNode(true); vis.querySelectorAll('script,style').forEach((e) => e.remove());
  assert.ok(!/Claude (læser|klarer|finder|sorterer)/.test(vis.textContent), 'no "Claude does it" texts left');
  assert.match(vis.textContent, /AI’en/);
  ok('Danish: new texts translated, no leftover “Claude …” wording');

  d.getElementById('acc-del').click(); await sleep(200);
  { const k2 = []; for (let i = 0; i < w.localStorage.length; i++) k2.push(w.localStorage.key(i)); assert.equal(k2.filter((k) => k.startsWith('tldoc:')).length, 0); }
  ok('“Delete my data” clears local entries');
  assert.deepEqual(errors, []);
  ok('no script errors (local)');
  w.close();
}

/* ---------- 2. Cloud mode with a fake Supabase ---------- */
{
  const rows = new Map(); const invoked = []; const uploads = []; let signed = false; let nextReply = CHARGE;
  const mfaSt = { aal: 'aal1', factors: [] };
  const session = { user: { id: 'u-123', email: 'artem@example.com' } };
  const query = () => {
    const st = { f: [], op: 'select', range: null, single: false, payload: null };
    const exec = () => {
      if (st.op === 'upsert') { rows.set(st.payload.path, JSON.parse(JSON.stringify(st.payload.data))); return { error: null }; }
      const all = [...rows].map(([path, data]) => ({ path, data, parent: path.replace(/\/[^/]+$/, ''), id: path.split('/').pop() })).filter((r) => st.f.every(([k, v]) => r[k] === v));
      if (st.op === 'delete') { all.forEach((r) => rows.delete(r.path)); return { error: null }; }
      const out = st.range ? all.slice(st.range[0], st.range[1] + 1) : all;
      if (st.single) return { data: out[0] ? { data: out[0].data } : null, error: null };
      return { data: out.map((r) => ({ id: r.id, data: r.data })), error: null };
    };
    const api = {
      select() { return api; }, eq(k, v) { st.f.push([k, v]); return api; }, order() { return api; }, range(a, b) { st.range = [a, b]; return api; },
      maybeSingle() { st.single = true; return api; }, upsert(p) { st.op = 'upsert'; st.payload = p; return api; }, delete() { st.op = 'delete'; return api; },
      then(res, rej) { return Promise.resolve(exec()).then(res, rej); },
    };
    return api;
  };
  const fake = {
    auth: {
      getSession: async () => ({ data: { session: signed ? session : null } }),
      signInWithPassword: async ({ password }) => (password === 'secret1' ? (signed = true, { data: { session }, error: null }) : { data: { session: null }, error: { message: 'Invalid login credentials' } }),
      signUp: async () => ({ data: { session: null }, error: null }),
      onAuthStateChange() {}, signOut: async () => {},
      mfa: fakeMfa(mfaSt), refreshSession: async () => ({ data: {}, error: null }),
    },
    from: () => query(),
    storage: { from: () => ({
      upload: async (name) => { uploads.push(name); return { data: { path: name }, error: null }; },
      createSignedUrls: async (ids) => ({ data: ids.map((p) => ({ path: p, signedUrl: 'https://signed.test/' + p, error: null })), error: null }),
      list: async () => ({ data: [], error: null }), remove: async () => ({ error: null }),
    }) },
    functions: { invoke: async (name, { body }) => { invoked.push({ name, body }); return { data: { text: JSON.stringify(nextReply), provider: 'anthropic', model: 'claude-haiku-5-5', left: 49 }, error: null }; } },
    rpc: async (name) => (name === 'admin_stats' ? { data: { users: 12, users_7d: 3, cars: 9, cars_shared: 4, entries: 321, posts: 5, ai_today: 17, ai_7d: 88, ai_30d: 300, ai_users_today: 6, ai_max_user_today: 7 }, error: null } : { data: 0, error: null }),
  };
  const { w, d, errors } = await open({
    'config.js': 'window.TL_CONFIG={supabaseUrl:"https://demo.supabase.co",supabaseKey:"sb_publishable_test"};',
    'vendor/supabase.js': 'window.supabase={createClient:function(){return window.__fake}};',
  }, (w) => { w.__fake = fake; });
  assert.equal(w.TLAPI.mode, 'cloud');
  assert.ok(!d.getElementById('auth').hidden, 'sign-in screen shown');
  assert.ok(d.body.classList.contains('authon'));
  assert.equal(d.querySelectorAll('#authform .feat li').length, 4);
  assert.match(d.querySelector('#authform .feat').textContent, /ИИ|AI/);
  ok('cloud mode: sign-in screen first, with 4 points about what the site does');

  d.getElementById('au-email').value = 'artem@example.com';
  d.getElementById('au-pass').value = 'wrong';
  d.getElementById('authform').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true })); await sleep(100);
  assert.match(d.getElementById('au-msg').textContent, /Invalid login credentials/);
  ok('wrong password: error shown');

  d.getElementById('au-pass').value = 'secret1';
  d.getElementById('authform').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true })); await sleep(700);
  assert.ok(d.getElementById('auth').hidden); assert.ok(!d.body.classList.contains('authon'));
  ok('signed in: app opens');

  await say(d, 'зарядил дома 38,4 кВт·ч за 96,5 крон', 900);
  assert.equal(invoked.length, 1); assert.equal(invoked[0].name, 'ai-read');
  assert.deepEqual(Object.keys(invoked[0].body).sort(), ['image', 'prompt'], 'only the text/photo is sent — no keys, no provider');
  const paths = [...rows.keys()];
  assert.ok(paths.some((p) => p.startsWith('data/users/u-123/car/items/')), 'item stored under the user');
  ok('text → ai-read function → charge stored in Supabase under the user');
  nextReply = { records: [{ type: 'expense', date: '2026-12-10', cat: 'tires', cost: 4200, currency: 'DKK' }] };
  await say(d, 'купил зимние шины за 4200 крон', 900);
  const exp = [...rows.entries()].find(([k, v]) => k.startsWith('data/users/u-123/car/items/') && v.type === 'expense');
  assert.ok(exp, 'expense stored'); assert.equal(exp[1].cat, 'tires'); assert.equal(exp[1].cost, 4200);
  ok('“bought winter tyres for 4200” → expense, category tyres, 4200 DKK');

  const charges = () => [...rows.entries()].filter(([k, v]) => k.startsWith('data/users/u-123/car/items/') && v.type === 'charge').length;
  nextReply = CHARGE;
  await say(d, 'зарядил дома 38,4 кВт·ч за 96,5 крон', 900);
  assert.equal(charges(), 1, 'same charge not saved twice');
  assert.match(d.getElementById('toast').textContent, /already saved|уже есть/i);
  ok('same charge again → not saved, says which record already exists');
  nextReply = { records: [{ type: 'charge', date: '2026-12-13', kwh: 38.6, cost: 96.5, currency: 'DKK', location: 'home' }] };
  await say(d, 'зарядил дома 38,6 кВт·ч за 96,5 крон', 900);
  assert.equal(charges(), 1, 'near-identical charge waits for a second press');
  const dr = d.querySelector('#drafts .draft'); assert.ok(dr, 'draft kept'); assert.match(dr.textContent, /already saved|уже есть/i);
  dr.querySelector('[data-act=dsave]').click(); await sleep(400);
  assert.equal(charges(), 2, 'second press saves it');
  ok('almost the same charge → asks once, saves on the second press');
  nextReply = { records: [{ type: 'odo', date: '2026-12-13', odometer_km: 9000 }] };
  rows.set('data/users/u-123/car/items/o1', { type: 'odo', date: '2026-12-01', odometer_km: 9500 });
  w.TLAPI.use('db').then((db) => db.doc('data/users/u-123/car/items/o1').set(rows.get('data/users/u-123/car/items/o1'))); await sleep(300);
  await say(d, 'пробег 9000', 900);
  const dr2 = d.querySelector('#drafts .draft'); assert.ok(dr2 && /odometer|пробег/i.test(dr2.textContent), 'odometer going backwards is questioned');
  dr2.querySelector('[data-act=ddel]').click(); await sleep(100);
  ok('odometer lower than an earlier reading → asks to check the numbers');

  // A photo entry: the picture gets a signed URL
  rows.set('data/users/u-123/car/items/ph1', { type: 'photo', date: '2026-12-13', note: 'car', asset: 'u-123/ph1.jpg' });
  w.TLAPI.use('db').then((db) => db.doc('data/users/u-123/car/items/ph1').set(rows.get('data/users/u-123/car/items/ph1')));
  w.location.hash = 'log'; await sleep(700);
  const img = d.querySelector('img[data-asset="u-123/ph1.jpg"]');
  assert.ok(img, 'photo rendered'); assert.equal(img.getAttribute('src'), 'https://signed.test/u-123/ph1.jpg');
  ok('private photo shown through a signed link');

  w.location.hash = 'car'; await sleep(200);
  assert.match(d.getElementById('acc-who').textContent, /artem@example\.com/);
  ok('account shows the signed-in e-mail');
  await sleep(200);
  assert.ok(!d.getElementById('adminset').hidden, 'owner panel visible for the owner');
  assert.match(d.getElementById('admfigs').textContent, /321/); assert.match(d.getElementById('admfigs').textContent, /17/);
  ok('owner panel: users, entries and AI use today (only for the owner)');

  assert.ok(!d.getElementById('mfaset').hidden); assert.match(d.getElementById('mfa-st').textContent, /Выключен|^Off/);
  d.getElementById('mfa-on').click(); await sleep(150);
  assert.ok(!d.getElementById('mfa-new').hidden, 'QR step shown');
  assert.match(d.getElementById('mfa-qr').getAttribute('src'), /^data:image\/svg/); assert.equal(d.getElementById('mfa-sec').textContent, 'JBSWY3DPEHPK3PXP');
  d.getElementById('mfa-code').value = '111111'; d.getElementById('mfa-ok').click(); await sleep(150);
  assert.match(d.getElementById('mfa-msg').textContent, /не подошёл|didn’t work/);
  d.getElementById('mfa-code').value = '123 456'; d.getElementById('mfa-ok').click(); await sleep(150);
  assert.match(d.getElementById('mfa-st').textContent, /Включён|^On:/); assert.ok(d.getElementById('mfa-new').hidden); assert.ok(!d.getElementById('mfa-off').hidden);
  assert.equal(mfaSt.factors.filter((f) => f.status === 'verified').length, 1);
  ok('two-step sign-in: QR + key shown, wrong code refused, right code turns it on');
  d.getElementById('mfa-off').click(); await sleep(150);
  assert.equal(mfaSt.factors.length, 0); assert.match(d.getElementById('mfa-st').textContent, /Выключен|^Off/);
  ok('two-step sign-in can be turned off again');
  assert.deepEqual(errors, []);
  ok('no script errors (cloud)');
  w.close();
}

/* ---------- 2b. Sign-in with two-step code; owner panel needs the code step ---------- */
{
  const mfaSt = { aal: 'aal1', factors: [{ id: 'f1', status: 'verified', factor_type: 'totp' }] };
  const session = { user: { id: 'u-9', email: 'owner@example.com' } };
  let signed = false;
  const empty = () => { const api = { select: () => api, eq: () => api, order: () => api, range: () => api, maybeSingle: () => api, upsert: () => api, delete: () => api, then: (r, j) => Promise.resolve({ data: [], error: null }).then(r, j) }; return api; };
  const fake = {
    auth: {
      getSession: async () => ({ data: { session: signed ? session : null } }),
      signInWithPassword: async () => { signed = true; return { data: { session }, error: null }; },
      signUp: async () => ({ data: { session: null }, error: null }), onAuthStateChange() {}, signOut: async () => {},
      mfa: fakeMfa(mfaSt), refreshSession: async () => ({ data: {}, error: null }),
    },
    from: () => empty(),
    storage: { from: () => ({ list: async () => ({ data: [], error: null }), createSignedUrls: async () => ({ data: [], error: null }) }) },
    functions: { invoke: async () => ({ data: null, error: null }) },
    rpc: async (name) => (name === 'admin_stats' ? { data: mfaSt.aal === 'aal2' ? { users: 3, mfa_users: 1 } : { need_mfa: true }, error: null } : { data: 0, error: null }),
  };
  const { w, d, errors } = await open({
    'config.js': 'window.TL_CONFIG={supabaseUrl:"https://demo.supabase.co",supabaseKey:"sb_publishable_test"};',
    'vendor/supabase.js': 'window.supabase={createClient:function(){return window.__fake}};',
  }, (w) => { w.__fake = fake; });
  d.getElementById('au-email').value = 'owner@example.com'; d.getElementById('au-pass').value = 'secret1';
  d.getElementById('authform').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true })); await sleep(300);
  assert.ok(!d.getElementById('auth').hidden, 'still on the sign-in screen'); assert.ok(d.getElementById('authform').hidden); assert.ok(!d.getElementById('mfaform').hidden);
  ok('password right → code step asked before the app opens');
  d.getElementById('mf-code').value = '000000';
  d.getElementById('mfaform').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true })); await sleep(200);
  assert.match(d.getElementById('mf-msg').textContent, /не подошёл|didn’t work/); assert.ok(!d.getElementById('auth').hidden);
  d.getElementById('mf-code').value = '123456';
  d.getElementById('mfaform').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true })); await sleep(600);
  assert.ok(d.getElementById('auth').hidden); assert.ok(!d.body.classList.contains('authon'));
  ok('wrong code refused, right code opens the app');
  w.location.hash = 'car'; await sleep(400);
  assert.ok(!d.getElementById('adminset').hidden); assert.ok(d.getElementById('adm-mfa').hidden); assert.match(d.getElementById('admfigs').textContent, /С двухшаговым входом|With two-step sign-in/);
  assert.match(d.getElementById('mfa-st').textContent, /Включён|^On:/);
  ok('after the code step: owner panel shows totals incl. users with two-step sign-in');
  assert.deepEqual(errors, []);
  ok('no script errors (two-step sign-in)');
  w.close();
}
{
  // Reopening with a saved password-only session: code step comes first; owner panel tells the owner what to do.
  const mfaSt = { aal: 'aal1', factors: [] };
  const session = { user: { id: 'u-9', email: 'owner@example.com' } };
  const empty = () => { const api = { select: () => api, eq: () => api, order: () => api, range: () => api, maybeSingle: () => api, upsert: () => api, delete: () => api, then: (r, j) => Promise.resolve({ data: [], error: null }).then(r, j) }; return api; };
  const fake = {
    auth: { getSession: async () => ({ data: { session } }), onAuthStateChange() {}, signOut: async () => {}, mfa: fakeMfa(mfaSt), refreshSession: async () => ({ data: {}, error: null }) },
    from: () => empty(), storage: { from: () => ({ list: async () => ({ data: [], error: null }), createSignedUrls: async () => ({ data: [], error: null }) }) },
    functions: { invoke: async () => ({ data: null, error: null }) },
    rpc: async (name) => (name === 'admin_stats' ? { data: { need_mfa: true }, error: null } : { data: 0, error: null }),
  };
  const { w, d, errors } = await open({
    'config.js': 'window.TL_CONFIG={supabaseUrl:"https://demo.supabase.co",supabaseKey:"sb_publishable_test"};',
    'vendor/supabase.js': 'window.supabase={createClient:function(){return window.__fake}};',
  }, (w) => { w.__fake = fake; });
  w.location.hash = 'car'; await sleep(400);
  assert.ok(!d.getElementById('adminset').hidden); assert.ok(!d.getElementById('adm-mfa').hidden); assert.equal(d.getElementById('admfigs').textContent, '');
  ok('owner without two-step sign-in: panel asks to turn it on, shows no numbers');
  assert.deepEqual(errors, []);
  w.close();
}

/* ---------- 3b. Starting point: older records stay in the log but are not counted ---------- */
{
  const { w, d, errors } = await open({}, (w) => {
    const S = (p, x) => w.localStorage.setItem('tldoc:' + p, JSON.stringify(x));
    w.localStorage.setItem('tl-lang', 'en');
    S('data/users/local/car', { model: 'Model Y', year: 2026, variant: 'Premium Long Range RWD', battery: 'unknown', wheels: '19"', tires: 'all', currency: 'DKK', nick: 'A', share: false, start_date: '2026-12-03', start_odo: 9000 });
    S('data/users/local/car/items/c1', { type: 'charge', date: '2026-12-01', kwh: 37.5, cost: 75, currency: 'DKK', location: 'home', created: 1 });
    S('data/users/local/car/items/c2', { type: 'charge', date: '2026-12-05', kwh: 44.4, cost: 160, currency: 'DKK', location: 'supercharger', created: 2 });
    S('data/users/local/car/items/c3', { type: 'charge', date: '2026-12-07', kwh: 10, cost: 50, currency: 'DKK', location: 'public', created: 3 });
    S('data/users/local/car/items/e1', { type: 'expense', date: '2026-11-02', cat: 'insurance', cost: 6000, currency: 'DKK', created: 4 });
    S('data/users/local/car/items/b1', { type: 'battery', date: '2026-12-10', range_km: 560, odometer_km: 9873, created: 5 });
  });
  w.location.hash = 'me'; await sleep(400);
  assert.match(d.getElementById('exnote').textContent, /Total for 12 months: 210 DKK/);
  assert.match(d.getElementById('figs').textContent, /873/);
  assert.match(d.getElementById('carcard').textContent, /Counting from/);
  ok('starting point: costs 210 DKK (older charge and insurance left out), 873 km driven since 9 000 km');
  w.location.hash = 'log'; await sleep(300);
  const before = [...d.querySelectorAll('#entries li')].filter((li) => /before the starting point/.test(li.textContent)).length;
  assert.equal(before, 2); assert.equal(d.querySelectorAll('#entries li').length, 5);
  ok('log keeps all 5 records and marks the 2 older ones as not counted');
  w.location.hash = 'car'; await sleep(300);
  assert.equal(d.getElementById('c-sd').value, '2026-12-03'); assert.equal(d.getElementById('c-so').value, '9000');
  ok('car settings show the starting point');
  assert.deepEqual(errors, []);
  w.close();
}

/* ---------- 3. New features: battery, real range, temperature, charging places, comparison, export/import ---------- */
{
  const seed = (w) => {
    const S = (p, d) => w.localStorage.setItem('tldoc:' + p, JSON.stringify(d));
    w.localStorage.setItem('tl-lang', 'ru');
    S('data/users/local/car', { model: 'Model Y', year: 2026, variant: 'Premium Long Range RWD', battery: 'unknown', wheels: '19"', tires: 'all', currency: 'DKK', nick: 'Artem', share: true, sharePhotos: false, capNew: 75, fuelL100: 6.5, fuelPrice: 14 });
    S('data/users/local/car/items/c1', { type: 'charge', date: '2026-12-01', kwh: 37.5, cost: 75, currency: 'DKK', location: 'home', soc_start: 30, soc_end: 80, created: 1 });
    S('data/users/local/car/items/c2', { type: 'charge', date: '2026-12-05', kwh: 44.4, cost: 160, currency: 'DKK', location: 'supercharger', soc_start: 20, soc_end: 80, created: 2 });
    S('data/users/local/car/items/c3', { type: 'charge', date: '2026-12-07', kwh: 10, cost: 50, currency: 'DKK', location: 'public', created: 3 });
    S('data/users/local/car/items/t1', { type: 'trip', date: '2026-12-02', km: 100, kwh: 19, temp_c: -3, created: 4 });
    S('data/users/local/car/items/t2', { type: 'trip', date: '2026-07-02', km: 100, kwh: 14, temp_c: 22, created: 5 });
    S('data/users/local/car/items/e1', { type: 'expense', date: '2026-10-20', cat: 'tires', cost: 4000, currency: 'DKK', odometer_km: 9000, created: 8 });
    S('data/users/local/car/items/e2', { type: 'expense', date: '2026-11-02', cat: 'insurance', cost: 6000, currency: 'DKK', created: 9 });
    S('data/users/local/car/items/b1', { type: 'battery', date: '2026-12-10', range_km: 560, odometer_km: 9873, created: 6 });
    S('cars/other1', { model: 'Model Y', year: 2026, variant: 'Premium Long Range RWD', nick: 'Ole', currency: 'DKK', stats: { n: 5, whkm: 150, range: 600, odo: 2000, km: 2000 } });
    S('cars/local', { model: 'Model Y', year: 2026, variant: 'Premium Long Range RWD', nick: 'Artem', currency: 'DKK', stats: { n: 6, whkm: 165, range: 560, odo: 9873, km: 9873 } });
    S('cars/other2', { model: 'Model Y', year: 2026, variant: 'Premium Long Range RWD', nick: 'Eva', currency: 'DKK', stats: { n: 5, whkm: 160, range: 590, odo: 30000, km: 30000 } });
  };
  const downloads = [];
  const { w, d, errors } = await open({}, (w) => {
    seed(w);
    w.URL.createObjectURL = (b) => { downloads.push(b); return 'blob:x'; };
    w.HTMLAnchorElement.prototype.click = function () { downloads.push(this.download); };
  });
  await sleep(300);
  const bf = d.getElementById('bfigs').textContent;
  // capacity: 37.5/0.5 = 75, 44.4/0.6 = 74 → median 74.5; health = 74.5/75 = 99.3 %
  assert.match(bf, /74,5/); assert.match(bf, /99,3/); assert.match(bf, /560/);
  assert.match(d.getElementById('bnote').textContent, /2 зарядкам/);
  ok('battery: capacity 74,5 kWh from 2 charges, health 99,3 %, range 560 km');
  const rr = d.getElementById('realr').textContent;
  // winter 190 Wh/km → 74.5/0.190 = 392 km; summer 140 → 532 km
  assert.match(rr, /392/); assert.match(rr, /532/);
  ok('real range by season: winter ≈392 km, summer ≈532 km');
  const tb = d.getElementById('tempb').textContent;
  assert.match(tb, /190/); assert.match(tb, /140/);
  ok('consumption by temperature: 190 Wh/km below 0 °C, 140 Wh/km above 20 °C');
  const pl = d.getElementById('places').textContent;
  assert.match(pl, /Дома/); assert.match(pl, /Supercharger/); assert.match(pl, /Публичные/);
  assert.match(pl, /Дома38412 DKK/); assert.match(pl, /3,6 DKK/); assert.match(pl, /Публичные10115 DKK/);
  ok('charging places: home 2 · Supercharger 3,6 · public 5 DKK/kWh, shares 41/48/11 %');
  const fu = d.getElementById('fuelcmp').textContent;
  // petrol 6.5 l × 14 = 91 DKK/100 km; electricity 3.101 DKK/kWh × 165 Wh/km = 51.17 → saved 398 DKK per 1000 km, ≈3932 over 9873 km
  assert.match(fu, /91/); assert.match(fu, /51,17/); assert.match(fu, /398/); assert.match(fu, /3\s?932/);
  ok('versus petrol: 91 vs 51,17 DKK per 100 km, 398 DKK saved per 1000 km');
  const ex = d.getElementById('exb').textContent, exn = d.getElementById('exnote').textContent;
  assert.match(ex, /Зарядка/); assert.match(ex, /Шины и диски/); assert.match(ex, /Страховка/); assert.match(ex, /6\s?000 DKK/);
  // 285 charging + 4000 + 6000 = 10 285 DKK; odometer 9000 → 9873 = 873 km → 1178,12 DKK per 100 km
  assert.match(exn, /10\s?285 DKK/); assert.match(exn, /1\s?178,12 DKK на 100 км/);
  ok('all car costs: charging + tyres + insurance = 10 285 DKK for 12 months, per 100 km shown');
  assert.ok(d.querySelector('#vmoney svg'), 'money ring drawn'); assert.match(d.getElementById('vmoney').textContent.replace(/\s/g, ''), /10285/);
  assert.ok(d.querySelector('#vcum svg path'), 'running total drawn');
  assert.equal(d.querySelectorAll('#vprice circle').length, 3, 'one dot per charge with a price');
  assert.ok(d.querySelector('#bgauge svg'), 'battery health gauge drawn');
  ok('charts: money ring 10 285 DKK, running total, price per kWh dots, battery gauge');

  w.location.hash = 'owners'; await sleep(400);
  const sc = d.getElementById('g-scatter');
  assert.equal(sc.querySelectorAll('circle').length, 3, 'two owners + you');
  assert.ok(sc.querySelector('circle[fill="var(--red)"]'), 'you highlighted');
  ok('owners: range-vs-mileage chart with you highlighted');

  w.location.hash = 'car'; await sleep(300);
  assert.equal(d.getElementById('c-cap').value, '75');
  d.querySelector('.refbox').open = true;
  const ref = d.getElementById('reflist');
  assert.match(ref.textContent, /Premium RWD \(Juniper\)/); assert.match(ref.textContent, /EV Database/);
  ref.querySelector('[data-act=refuse][data-cap="74"]').click();
  assert.equal(d.getElementById('c-cap').value, '74');
  ok('car settings: EV Database reference fills the capacity');

  d.querySelector('[data-act=expjson]').click(); await sleep(50);
  const blob = downloads.find((x) => x && x.type === 'application/json');
  assert.ok(blob, 'json blob created');
  const backup = JSON.parse(await blob.text());
  assert.equal(backup.app, 'tesla-logbook'); assert.equal(backup.items.length, 8);
  d.querySelector('[data-act=expcsv]').click(); await sleep(50);
  const csv = downloads.find((x) => x && /text\/csv/.test(x.type));
  const csvText = await csv.text();
  assert.equal(csvText.split('\r\n').length, 9); assert.match(csvText, /;37,5;/); assert.match(csvText, /Шины и диски/);
  ok('export: backup with 8 entries, CSV with 8 rows incl. expense categories');

  // restore into an empty app
  const { w: w2, d: d2, errors: e2 } = await open({}, (w) => { w.localStorage.setItem('tl-lang', 'ru'); });
  const input = d2.getElementById('impf');
  const file = new w2.File([JSON.stringify(backup)], 'backup.json', { type: 'application/json' });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new w2.Event('change', { bubbles: true })); await sleep(800);
  const keys2 = []; for (let i = 0; i < w2.localStorage.length; i++) keys2.push(w2.localStorage.key(i));
  assert.equal(keys2.filter((k) => k.startsWith('tldoc:data/users/local/car/items/')).length, 8);
  assert.ok(keys2.includes('tldoc:data/users/local/car'), 'car restored');
  assert.match(d2.getElementById('dtmsg').textContent, /8/);
  input.dispatchEvent(new w2.Event('change', { bubbles: true })); await sleep(600);
  const keys3 = []; for (let i = 0; i < w2.localStorage.length; i++) keys3.push(w2.localStorage.key(i));
  assert.equal(keys3.filter((k) => k.startsWith('tldoc:data/users/local/car/items/')).length, 8, 'no duplicates on second import');
  ok('import: 8 entries and the car restored; importing again adds no duplicates');
  assert.deepEqual(errors.concat(e2), []);
  ok('no script errors (new features)');
  w.close(); w2.close();
}
console.log(`\nWeb app: ${n} checks passed`);
