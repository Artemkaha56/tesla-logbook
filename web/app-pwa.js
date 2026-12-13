/* Settings for the standalone app: account, install button, offline support. AI keys are set by the owner on the server. */
(function () {
  'use strict';
  const A = window.TLAPI;
  const $ = (id) => document.getElementById(id);
  const t = (k) => (window.TL_t ? window.TL_t(k) : k);
  const toast = (m) => (window.TL_toast ? window.TL_toast(m) : null);

  // Owner panel: admin_stats() returns data only for accounts listed in app_admins.
  let adm = null;
  function fillAdmin() {
    const box = $('adminset');
    if (!adm) { box.hidden = true; return; }
    $('adm-mfa').hidden = !adm.need_mfa;
    if (adm.need_mfa) { $('admfigs').innerHTML = ''; box.hidden = false; return; }
    const F = (k, v) => `<div class="fig"><b>${Number(v || 0).toLocaleString(document.documentElement.lang || 'en')}</b><span>${t(k)}</span></div>`;
    $('admfigs').innerHTML = F('adm_users', adm.users) + F('adm_new', adm.users_7d) + F('adm_cars', adm.cars) + F('adm_shared', adm.cars_shared) +
      F('adm_entries', adm.entries) + F('adm_posts', adm.posts) + F('adm_ai_today', adm.ai_today) + F('adm_ai_7d', adm.ai_7d) +
      F('adm_ai_30d', adm.ai_30d) + F('adm_ai_users', adm.ai_users_today) + F('adm_ai_max', adm.ai_max_user_today) + F('adm_mfa_users', adm.mfa_users);
    box.hidden = false;
  }
  async function loadAdmin() {
    if (A.mode !== 'cloud' || !A.supabase) return;
    try { const { data, error } = await A.supabase.rpc('admin_stats'); adm = error ? null : data; } catch (e) { adm = null; }
    fillAdmin();
  }
  window.addEventListener('hashchange', () => { if (location.hash === '#car') loadAdmin(); });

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

  // Two-step sign-in (code from an authenticator app)
  let mfaOn = false, pending = null;
  const mmsg = (k) => { $('mfa-msg').textContent = k ? t(k) : ''; };
  function fillMfa() {
    if (A.mode !== 'cloud') return;
    $('mfaset').hidden = false;
    $('mfa-st').textContent = t(mfaOn ? 'mfa_is_on' : 'mfa_is_off');
    $('mfa-on').hidden = mfaOn || !!pending; $('mfa-off').hidden = !mfaOn; $('mfa-new').hidden = !pending;
  }
  async function loadMfa() {
    if (A.mode !== 'cloud') return;
    try { mfaOn = await A.account.mfa.on(); } catch (e) { mfaOn = false; }
    fillMfa();
  }
  $('mfa-on').addEventListener('click', async () => {
    const b = $('mfa-on'); b.disabled = true; mmsg('auth_wait');
    try {
      pending = await A.account.mfa.start();
      $('mfa-qr').src = pending.qr; $('mfa-sec').textContent = pending.secret; $('mfa-code').value = '';
      mmsg(''); fillMfa(); setTimeout(() => $('mfa-code').focus(), 50);
    } catch (e) { $('mfa-msg').textContent = t('auth_err') + ((e && e.message) || e); }
    finally { b.disabled = false; }
  });
  $('mfa-ok').addEventListener('click', async () => {
    if (!pending) return;
    const b = $('mfa-ok'); b.disabled = true;
    try {
      await A.account.mfa.confirm(pending.id, $('mfa-code').value);
      pending = null; mfaOn = true; mmsg('mfa_done'); fillMfa(); loadAdmin();
    } catch (e) { mmsg('mfa_wrong'); $('mfa-code').select(); }
    finally { b.disabled = false; }
  });
  $('mfa-cancel').addEventListener('click', async () => {
    if (pending) await A.account.mfa.cancel(pending.id);
    pending = null; mmsg(''); fillMfa();
  });
  $('mfa-off').addEventListener('click', async () => {
    if (!window.confirm(t('mfa_off_q'))) return;
    const b = $('mfa-off'); b.disabled = true;
    try { await A.account.mfa.off(); mfaOn = false; mmsg('mfa_offed'); fillMfa(); loadAdmin(); }
    catch (e) { $('mfa-msg').textContent = t('auth_err') + ((e && e.message) || e); }
    finally { b.disabled = false; }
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
  $('lang').addEventListener('change', () => setTimeout(() => { fillAcc(); fillAdmin(); fillMfa(); document.dispatchEvent(new Event('tl-lang')); }, 0));

  A.use('user').then(() => { fillAcc(); loadAdmin(); loadMfa(); }).catch(() => {});

  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }
})();
