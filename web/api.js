/* TLAPI — storage, sign-in, photos, AI and dictation for the standalone app.
   Gives the page the same small interface it had inside Claude (db / user / assets / sample / dictation).
   Two modes:
     cloud — config.js has supabaseUrl + supabaseKey: Supabase account, database, photo storage, AI via the ai-read function
     local — no config: everything stays in this browser, without AI (preview only).
   AI keys live only on the server (the owner sets them); users never enter or send keys. */
(function () {
  'use strict';
  const cfg = window.TL_CONFIG || {};
  const cloud = !!(cfg.supabaseUrl && cfg.supabaseKey && window.supabase && window.supabase.createClient);
  const sb = cloud ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  }) : null;
  const BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const $ = (s) => document.getElementById(s);
  const tr = (k) => (window.TL_t ? window.TL_t(k) : k);
  let uid = null, email = '';

  const coded = (code, details) => { const e = new Error(code); e.code = code; if (details) e.details = details; return e; };
  const wrap = (err) => { const e = new Error((err && err.message) || 'error'); e.code = (err && (err.code || err.statusCode)) || 'db'; return e; };
  const makeId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

  /* ---------------- sign-in ---------------- */
  let authPromise = null;
  function ensureAuth() {
    if (authPromise) return authPromise;
    authPromise = (async () => {
      if (!cloud) { uid = 'local'; return; }
      const { data } = await sb.auth.getSession();
      if (data && data.session) {
        uid = data.session.user.id; email = data.session.user.email || '';
        if (await needCode()) { document.body.classList.add('authon'); $('auth').hidden = false; $('authform').hidden = true; await showCode(); }
        return;
      }
      await showAuth();
    })();
    return authPromise;
  }

  /* two-step sign-in: a code from an authenticator app (TOTP) */
  async function needCode() {
    try {
      const { data } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
      return !!data && data.currentLevel === 'aal1' && data.nextLevel === 'aal2';
    } catch (e) { return false; }
  }
  const codeOf = (v) => String(v || '').replace(/\D/g, '').slice(0, 6);
  function showCode() {
    return new Promise((resolve) => {
      const box = $('auth'), form = $('mfaform'), msg = $('mf-msg'), go = $('mf-go'), inp = $('mf-code');
      $('authform').hidden = true; form.hidden = false; inp.value = ''; msg.textContent = '';
      setTimeout(() => inp.focus(), 50);
      $('mf-out').onclick = () => sb.auth.signOut().finally(() => location.reload());
      form.onsubmit = async (e) => {
        e.preventDefault();
        const code = codeOf(inp.value);
        if (code.length !== 6) { msg.textContent = tr('mfa_bad'); return; }
        go.disabled = true; msg.textContent = tr('auth_wait');
        try {
          const { data } = await sb.auth.mfa.listFactors();
          const f = data && data.totp && data.totp[0];
          if (!f) throw new Error('no factor');
          const r = await sb.auth.mfa.challengeAndVerify({ factorId: f.id, code });
          if (r.error) throw r.error;
          form.hidden = true; box.hidden = true; document.body.classList.remove('authon'); msg.textContent = '';
          resolve();
        } catch (err) {
          msg.textContent = tr('mfa_wrong'); inp.select();
        } finally { go.disabled = false; }
      };
    });
  }
  const mfa = {
    async on() {
      if (!cloud) return false;
      const { data, error } = await sb.auth.mfa.listFactors();
      if (error) throw wrap(error);
      return !!(data && data.totp && data.totp.length);
    },
    async start() {
      const { data } = await sb.auth.mfa.listFactors();
      for (const f of (data && data.all) || []) if (f.status !== 'verified') await sb.auth.mfa.unenroll({ factorId: f.id });
      const r = await sb.auth.mfa.enroll({ factorType: 'totp', issuer: 'Carlogbog', friendlyName: 'Carlogbog ' + makeId().slice(-6) });
      if (r.error) throw wrap(r.error);
      return { id: r.data.id, qr: r.data.totp.qr_code, secret: r.data.totp.secret };
    },
    async confirm(id, code) {
      const r = await sb.auth.mfa.challengeAndVerify({ factorId: id, code: codeOf(code) });
      if (r.error) throw wrap(r.error);
    },
    async cancel(id) { try { await sb.auth.mfa.unenroll({ factorId: id }); } catch (e) { /* ignore */ } },
    async off() {
      const { data } = await sb.auth.mfa.listFactors();
      for (const f of (data && data.totp) || []) { const r = await sb.auth.mfa.unenroll({ factorId: f.id }); if (r.error) throw wrap(r.error); }
      await sb.auth.refreshSession();
    },
  };
  if (sb) sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT' && uid) location.reload(); });

  function showAuth() {
    return new Promise((resolve) => {
      const box = $('auth'), form = $('authform'), msg = $('au-msg'), go = $('au-go'), mode = $('au-mode');
      let signup = false;
      const label = () => { go.textContent = tr(signup ? 'auth_up' : 'auth_in'); mode.textContent = tr(signup ? 'auth_to_in' : 'auth_to_up'); $('au-pass').autocomplete = signup ? 'new-password' : 'current-password'; };
      document.body.classList.add('authon'); box.hidden = false; label();
      setTimeout(() => $('au-email').focus(), 50);
      mode.onclick = () => { signup = !signup; msg.textContent = ''; label(); };
      document.addEventListener('tl-lang', label);
      form.onsubmit = async (e) => {
        e.preventDefault();
        const em = $('au-email').value.trim(), pw = $('au-pass').value;
        go.disabled = true; msg.textContent = tr('auth_wait');
        try {
          const r = signup ? await sb.auth.signUp({ email: em, password: pw }) : await sb.auth.signInWithPassword({ email: em, password: pw });
          if (r.error) throw r.error;
          if (!r.data.session) { msg.textContent = tr('auth_mail'); signup = false; label(); return; }
          uid = r.data.session.user.id; email = r.data.session.user.email || em;
          msg.textContent = '';
          document.removeEventListener('tl-lang', label);
          if (await needCode()) { await showCode(); resolve(); return; }
          box.hidden = true; document.body.classList.remove('authon');
          resolve();
        } catch (err) {
          msg.textContent = tr('auth_err') + ((err && err.message) || err);
        } finally { go.disabled = false; }
      };
    });
  }

  /* ---------------- documents ---------------- */
  const PAGE = 1000;
  const cloudStore = {
    async get(path) {
      const { data, error } = await sb.from('docs').select('data').eq('path', path).maybeSingle();
      if (error) throw wrap(error);
      return data ? data.data : null;
    },
    async list(parent) {
      const out = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await sb.from('docs').select('id,data').eq('parent', parent).order('path').range(from, from + PAGE - 1);
        if (error) throw wrap(error);
        out.push(...(data || []));
        if (!data || data.length < PAGE) break;
      }
      return out;
    },
    async set(path, data) { const { error } = await sb.from('docs').upsert({ path, data }, { onConflict: 'path' }); if (error) throw wrap(error); },
    async del(path) { const { error } = await sb.from('docs').delete().eq('path', path); if (error) throw wrap(error); },
  };
  const LP = 'tldoc:';
  const localStore = {
    async get(path) { const v = localStorage.getItem(LP + path); return v == null ? null : JSON.parse(v); },
    async list(parent) {
      const pre = LP + parent + '/', out = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(pre) && !k.slice(pre.length).includes('/')) out.push({ id: k.slice(pre.length), data: JSON.parse(localStorage.getItem(k)) });
      }
      return out.sort((a, b) => a.id.localeCompare(b.id));
    },
    async set(path, data) {
      try { localStorage.setItem(LP + path, JSON.stringify(data)); } catch (e) { throw coded('storage_full'); }
    },
    async del(path) { localStorage.removeItem(LP + path); },
  };
  const store = cloud ? cloudStore : localStore;

  const listeners = new Set();
  const clone = (x) => (x == null ? x : JSON.parse(JSON.stringify(x)));
  const docSnap = (id, d) => ({ id, exists: d != null, data: () => (d == null ? undefined : clone(d)), metadata: { fromCache: false } });
  async function run(l) {
    try {
      if (l.kind === 'doc') l.cb(docSnap(l.path.split('/').pop(), await store.get(l.path)));
      else {
        const rows = await store.list(l.path);
        l.cb({ docs: rows.map((r) => ({ id: r.id, data: () => clone(r.data) })), size: rows.length, empty: !rows.length });
      }
    } catch (e) { if (l.err) l.err(e); else console.warn(e); }
  }
  function schedule(l) { clearTimeout(l.t); l.t = setTimeout(() => run(l), 60); }
  function notify(path) {
    const parent = path.replace(/\/[^/]+$/, '');
    for (const l of listeners) if ((l.kind === 'doc' && l.path === path) || (l.kind === 'col' && l.path === parent)) schedule(l);
  }
  function refreshAll() { for (const l of listeners) schedule(l); }
  function listen(l) { listeners.add(l); run(l); return () => listeners.delete(l); }

  function docRef(path) {
    return {
      id: path.split('/').pop(), path,
      async get() { return docSnap(path.split('/').pop(), await store.get(path)); },
      async set(data) { await store.set(path, clone(data)); notify(path); },
      async delete() { await store.del(path); notify(path); },
      collection(name) { return colRef(path + '/' + name); },
      onSnapshot(cb, err) { return listen({ kind: 'doc', path, cb, err }); },
    };
  }
  function colRef(path) {
    return {
      path,
      doc(id) { return docRef(path + '/' + (id || makeId())); },
      async get() { const rows = await store.list(path); return { docs: rows.map((r) => ({ id: r.id, data: () => clone(r.data) })) }; },
      onSnapshot(cb, err) { return listen({ kind: 'col', path, cb, err }); },
    };
  }
  const db = { doc: docRef, collection: colRef };
  if (cloud) {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshAll(); });
    setInterval(() => { if (document.visibilityState === 'visible') refreshAll(); }, 90000);
  }

  /* ---------------- photos ---------------- */
  const urls = new Map(); // id -> { url, exp }
  let idb = null;
  function idbOpen() {
    if (idb) return idb;
    idb = new Promise((res, rej) => {
      const r = indexedDB.open('tl-blobs', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('b');
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
    return idb;
  }
  async function idbDo(mode, fn) {
    const d = await idbOpen();
    return new Promise((res, rej) => { const tx = d.transaction('b', mode); const r = fn(tx.objectStore('b')); tx.oncomplete = () => res(r && r.result); tx.onerror = () => rej(tx.error); });
  }
  const extOf = (b) => (/png/.test(b.type) ? 'png' : /webp/.test(b.type) ? 'webp' : 'jpg');
  const assets = {
    async upload(blob) {
      let id;
      if (cloud) {
        id = uid + '/' + makeId() + '.' + extOf(blob);
        const { error } = await sb.storage.from('media').upload(id, blob, { contentType: blob.type || 'image/jpeg', upsert: false, cacheControl: '31536000' });
        if (error) throw wrap(error);
      } else {
        id = 'local/' + makeId() + '.' + extOf(blob);
        await idbDo('readwrite', (s) => s.put(blob, id));
      }
      urls.set(id, { url: URL.createObjectURL(blob), exp: Infinity });
      return { id };
    },
  };
  function assetUrl(id) { const c = urls.get(id); return c && c.exp > Date.now() ? c.url : BLANK; }
  let hydT = null;
  async function hydrate() {
    hydT = null;
    const imgs = Array.from(document.querySelectorAll('img[data-asset]'));
    const need = new Set();
    for (const im of imgs) { const c = urls.get(im.dataset.asset); if (c && c.exp > Date.now()) { if (im.src !== c.url) im.src = c.url; } else need.add(im.dataset.asset); }
    if (!need.size) return;
    const ids = Array.from(need);
    try {
      if (cloud) {
        for (let i = 0; i < ids.length; i += 100) {
          const chunk = ids.slice(i, i + 100);
          const { data, error } = await sb.storage.from('media').createSignedUrls(chunk, 3600);
          if (error || !data) continue;
          for (const r of data) urls.set(r.path, r.signedUrl ? { url: r.signedUrl, exp: Date.now() + 50 * 60e3 } : { url: BLANK, exp: Date.now() + 5 * 60e3 });
        }
      } else {
        for (const id of ids) { const b = await idbDo('readonly', (s) => s.get(id)); urls.set(id, { url: b ? URL.createObjectURL(b) : BLANK, exp: Infinity }); }
      }
    } catch (e) { console.warn('photos', e); }
    for (const im of imgs) { const c = urls.get(im.dataset.asset); if (c && im.src !== c.url) im.src = c.url; }
  }
  const scheduleHydrate = () => { if (!hydT) hydT = setTimeout(hydrate, 30); };
  new MutationObserver(scheduleHydrate).observe(document.documentElement, { childList: true, subtree: true });

  /* ---------------- AI (owner's keys on the server) ---------------- */
  const ai = { last: null };
  async function b64(blob) {
    const a = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode.apply(null, a.subarray(i, i + 0x8000));
    return btoa(s);
  }
  async function sampleCall(prompt, o) {
    if (!cloud) throw coded('no_server');
    o = o || {};
    const blob = o.images && o.images[0];
    const image = blob ? { data: await b64(blob), media_type: ['image/png', 'image/webp'].includes(blob.type) ? blob.type : 'image/jpeg' } : null;
    const { data, error } = await sb.functions.invoke('ai-read', { body: { prompt, image } });
    if (error) {
      let code = 'ai_failed', det;
      try { const j = await error.context.json(); code = j.error || code; det = j.details; } catch (e) { if (error.name === 'FunctionsFetchError' || error.name === 'FunctionsRelayError') code = 'network'; }
      throw coded(code, det);
    }
    ai.last = { provider: data.provider, model: data.model, left: data.left };
    return { text: data.text };
  }
  const sample = Object.assign((p, o) => sampleCall(p, o), { limits: async () => ({ images: true }) });

  /* ---------------- dictation (browser speech recognition) ---------------- */
  const SPEECH = { ru: 'ru-RU', uk: 'uk-UA', da: 'da-DK', en: 'en-US', sv: 'sv-SE', nb: 'nb-NO', de: 'de-DE' };
  function dictation() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR || navigator.standalone === true) return null; // not available in iPhone home-screen apps: keyboard mic instead
    const h = { partial: [], final: [], state: [] };
    const emit = (k, v) => h[k].forEach((f) => { try { f(v); } catch (e) { /* ignore */ } });
    let rec = null, on = false, reason = 'stopped';
    document.addEventListener('visibilitychange', () => { if (document.hidden && on && rec) { reason = 'hidden'; try { rec.stop(); } catch (e) { /* ignore */ } } });
    return {
      onPartial(f) { h.partial.push(f); }, onFinal(f) { h.final.push(f); }, onState(f) { h.state.push(f); },
      active() { return on; },
      start() {
        return new Promise((resolve, reject) => {
          if (on) return resolve();
          let started = false;
          rec = new SR(); reason = 'stopped';
          rec.lang = SPEECH[document.documentElement.lang] || navigator.language || 'en-US';
          rec.interimResults = true; rec.continuous = true;
          rec.onstart = () => { on = true; started = true; emit('state', { state: 'listening' }); resolve(); };
          rec.onresult = (e) => {
            let interim = '';
            for (let i = e.resultIndex; i < e.results.length; i++) {
              const r = e.results[i];
              if (r.isFinal) { const tx = (r[0] && r[0].transcript || '').trim(); if (tx) emit('final', { text: ' ' + tx }); } else interim += r[0].transcript;
            }
            emit('partial', { text: interim });
          };
          rec.onerror = (e) => {
            reason = e.error === 'not-allowed' || e.error === 'service-not-allowed' ? 'not_granted' : e.error === 'no-speech' || e.error === 'aborted' ? 'stopped' : 'unavailable';
            if (!started) reject(coded(reason));
          };
          rec.onend = () => { const was = on; on = false; emit('partial', { text: '' }); if (was || started) emit('state', { state: 'idle', reason }); if (!started) reject(coded(reason)); };
          try { rec.start(); } catch (e) { reject(coded('unavailable')); }
        });
      },
      stop() {
        return new Promise((res) => {
          if (!rec || !on) return res();
          const r = rec, prev = r.onend;
          r.onend = (ev) => { if (prev) prev(ev); res(); };
          reason = 'stopped';
          try { r.stop(); } catch (e) { res(); }
        });
      },
    };
  }

  /* ---------------- account ---------------- */
  const account = {
    email: () => email,
    mfa,
    async signOut() { if (sb) await sb.auth.signOut(); location.reload(); },
    async deleteMyData() {
      if (cloud) {
        for (;;) {
          const { data, error } = await sb.storage.from('media').list(uid, { limit: 1000 });
          if (error) throw wrap(error);
          if (!data || !data.length) break;
          const r = await sb.storage.from('media').remove(data.map((f) => uid + '/' + f.name));
          if (r.error) throw wrap(r.error);
          if (data.length < 1000) break;
        }
        const { error } = await sb.rpc('delete_my_data');
        if (error) throw wrap(error);
      } else {
        for (let i = localStorage.length - 1; i >= 0; i--) { const k = localStorage.key(i); if (k && k.startsWith(LP)) localStorage.removeItem(k); }
        try { await idbDo('readwrite', (s) => s.clear()); } catch (e) { /* ignore */ }
      }
    },
  };

  const user = { id: async () => uid, can: async () => true };
  async function use(name) {
    await ensureAuth();
    if (name === 'user') return user;
    if (name === 'db') return db;
    if (name === 'assets') return assets;
    if (name === 'sample') return sample;
    if (name === 'dictation') { const d = dictation(); if (!d) throw coded('unavailable'); return d; }
    throw coded('unknown');
  }

  window.TLAPI = { mode: cloud ? 'cloud' : 'local', use, ai, account, assetUrl, supabase: sb, _hydrate: hydrate };
})();
