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
    const F = (k, v) => `<div class="fig"><b>${Number(v || 0).toLocaleString(document.documentElement.lang || 'en')}</b><span>${t(k)}</span></div>`;
    $('admfigs').innerHTML = F('adm_users', adm.users) + F('adm_new', adm.users_7d) + F('adm_cars', adm.cars) + F('adm_shared', adm.cars_shared) +
      F('adm_entries', adm.entries) + F('adm_posts', adm.posts) + F('adm_ai_today', adm.ai_today) + F('adm_ai_7d', adm.ai_7d) +
      F('adm_ai_30d', adm.ai_30d) + F('adm_ai_users', adm.ai_users_today) + F('adm_ai_max', adm.ai_max_user_today);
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
  $('lang').addEventListener('change', () => setTimeout(() => { fillAcc(); fillAdmin(); document.dispatchEvent(new Event('tl-lang')); }, 0));

  A.use('user').then(() => { fillAcc(); loadAdmin(); }).catch(() => {});

  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }
})();
