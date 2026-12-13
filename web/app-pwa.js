/* Settings for the standalone app: account, install button, offline support. AI keys are set by the owner on the server. */
(function () {
  'use strict';
  const A = window.TLAPI;
  const $ = (id) => document.getElementById(id);
  const t = (k) => (window.TL_t ? window.TL_t(k) : k);
  const toast = (m) => (window.TL_toast ? window.TL_toast(m) : null);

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
  $('lang').addEventListener('change', () => setTimeout(() => { fillAcc(); document.dispatchEvent(new Event('tl-lang')); }, 0));

  A.use('user').then(fillAcc).catch(() => {});

  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }
})();
