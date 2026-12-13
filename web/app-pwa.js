/* Settings for the standalone app: AI choice and own keys, account, install button, offline support. */
(function () {
  'use strict';
  const A = window.TLAPI, P = A.providers;
  const $ = (id) => document.getElementById(id);
  const t = (k) => (window.TL_t ? window.TL_t(k) : k);
  const toast = (m) => (window.TL_toast ? window.TL_toast(m) : null);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function fillAI() {
    const s = A.ai.get();
    $('ai-prov').innerHTML = ['auto'].concat(P.PROVIDERS).map((p) =>
      `<option value="${p}"${p === s.provider ? ' selected' : ''}>${esc(p === 'auto' ? t('ai_auto') : P.LABELS[p])}</option>`).join('');
    for (const p of P.PROVIDERS) {
      $('ai-k-' + p).value = s.keys[p] || '';
      $('ai-m-' + p).value = s.models[p] || '';
      $('ai-m-' + p).placeholder = P.DEFAULT_MODELS[p];
    }
    const hasOwn = Object.values(s.keys).some(Boolean);
    $('ai-local').hidden = A.mode !== 'local' || hasOwn;
    if (A.mode === 'local' || hasOwn) $('ai-own').open = true;
  }
  function readAI() {
    const s = { provider: $('ai-prov').value, keys: {}, models: {} };
    for (const p of P.PROVIDERS) {
      const k = $('ai-k-' + p).value.trim(), m = $('ai-m-' + p).value.trim();
      if (k) s.keys[p] = k;
      if (m) s.models[p] = m;
    }
    return s;
  }
  const details = (e) => (e && e.details && e.details.length
    ? ' — ' + e.details.map((d) => (P.LABELS[d.provider] || d.provider) + ': ' + (d.status || '') + ' ' + (d.message || '')).join('; ')
    : '');

  $('aiform').addEventListener('submit', (e) => {
    e.preventDefault();
    A.ai.set(readAI());
    $('ai-msg').textContent = t('ai_saved');
    toast(t('ai_saved'));
    fillAI();
  });
  $('ai-test').addEventListener('click', async () => {
    A.ai.set(readAI());
    const b = $('ai-test');
    b.disabled = true;
    $('ai-msg').textContent = t('auth_wait');
    try {
      const sample = await A.use('sample');
      await sample('Reply with exactly this JSON and nothing else: {"records":[]}', {});
      const l = A.ai.last || {};
      $('ai-msg').textContent = t('ai_ok') + (P.LABELS[l.provider] || l.provider || '') + (l.model ? ' (' + l.model + ')' : '');
    } catch (e) {
      $('ai-msg').textContent = (t('err_' + (e && e.code)) || t('err_ai_failed')) + details(e);
    } finally { b.disabled = false; }
  });

  function fillAcc() {
    if (A.mode === 'local') {
      $('acc-local').hidden = false; $('acc-out').hidden = true; $('acc-who').hidden = true;
    } else {
      $('acc-who').textContent = A.account.email() ? t('acc_as') + A.account.email() : '';
    }
  }
  $('acc-out').addEventListener('click', () => A.account.signOut());
  $('acc-del').addEventListener('click', async () => {
    if (!window.confirm(t('acc_del_q'))) return;
    const b = $('acc-del');
    b.disabled = true;
    try {
      await A.account.deleteMyData();
      toast(t('acc_deleted'));
      setTimeout(() => location.reload(), 900);
    } catch (e) {
      toast(t('auth_err') + ((e && e.message) || e));
      b.disabled = false;
    }
  });

  // Install: Android/desktop Chrome offer a prompt; iPhone needs Share → Add to Home Screen.
  let deferred = null;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; $('inst').hidden = false; });
  $('inst').addEventListener('click', async () => {
    if (!deferred) return;
    deferred.prompt();
    try { await deferred.userChoice; } catch (e) { /* ignore */ }
    deferred = null; $('inst').hidden = true;
  });
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (ios && !navigator.standalone) $('inst-ios').hidden = false;

  // Language switch: refresh texts this file builds itself.
  $('lang').addEventListener('change', () => setTimeout(() => { fillAI(); fillAcc(); document.dispatchEvent(new Event('tl-lang')); }, 0));

  fillAI();
  A.use('user').then(fillAcc).catch(() => {});

  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }
})();
