/* Shared CSP-safe Web Push subscription helper for Admin Console and User Portal (zero innerHTML). */
(function () {
  function isSupported() {
    return (
      typeof window !== 'undefined' &&
      'serviceWorker' in navigator &&
      'PushManager' in window &&
      'Notification' in window &&
      (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')
    );
  }

  function urlBase64ToUint8Array(base64Url) {
    const padded = String(base64Url || '').replace(/-/g, '+').replace(/_/g, '/');
    const padding = '='.repeat((4 - (padded.length % 4)) % 4);
    const raw = window.atob(padded + padding);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) {
      out[i] = raw.charCodeAt(i);
    }
    return out;
  }

  async function ensureRegistration() {
    const existing = await navigator.serviceWorker.getRegistration('/');
    if (existing) return existing;
    return navigator.serviceWorker.register('/sw.js', { scope: '/' });
  }

  async function getState() {
    if (!isSupported()) {
      return { supported: false, permission: 'unsupported', subscribed: false, endpoint: null };
    }
    try {
      const reg = await ensureRegistration();
      const sub = await reg.pushManager.getSubscription();
      return {
        supported: true,
        permission: Notification.permission,
        subscribed: Boolean(sub && Notification.permission === 'granted'),
        endpoint: sub ? sub.endpoint : null,
      };
    } catch {
      return { supported: true, permission: Notification.permission, subscribed: false, endpoint: null };
    }
  }

  async function subscribe() {
    if (!isSupported()) {
      throw new Error('Push notifications require HTTPS (or localhost) and a modern browser.');
    }
    if (!window.SDApi || typeof window.SDApi.request !== 'function') {
      throw new Error('API client unavailable.');
    }

    const permission = Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission();
    if (permission !== 'granted') {
      throw new Error(
        permission === 'denied'
          ? 'Notifications are blocked in browser settings. Please allow notifications for this site.'
          : 'Notification permission was not granted.'
      );
    }

    const cfgRes = await window.SDApi.request('/api/push/config');
    const publicKey = cfgRes?.data?.public_key;
    if (!publicKey) throw new Error('Server push key unavailable.');

    const reg = await ensureRegistration();
    const readyReg = (await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((resolve) => setTimeout(() => resolve(reg), 4000)),
    ])) || reg;

    let sub = await readyReg.pushManager.getSubscription();
    if (!sub) {
      sub = await readyReg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });
    }

    const json = sub.toJSON();
    await window.SDApi.request('/api/push/subscribe', {
      method: 'POST',
      body: { subscription: json },
    });
    return { subscribed: true, endpoint: sub.endpoint };
  }

  async function unsubscribe() {
    if (!isSupported()) return { subscribed: false };
    try {
      const reg = await ensureRegistration();
      const sub = await reg.pushManager.getSubscription();
      const endpoint = sub ? sub.endpoint : '';
      if (sub) await sub.unsubscribe().catch(() => {});
      if (window.SDApi && typeof window.SDApi.request === 'function') {
        await window.SDApi.request('/api/push/unsubscribe', {
          method: 'POST',
          body: { endpoint },
        }).catch(() => {});
      }
    } catch {
      // Best-effort cleanup.
    }
    return { subscribed: false };
  }

  async function sendTest() {
    if (!window.SDApi || typeof window.SDApi.request !== 'function') {
      throw new Error('API client unavailable.');
    }
    const res = await window.SDApi.request('/api/push/test', { method: 'POST' });
    return res.data || {};
  }

  window.SDPush = {
    isSupported,
    getState,
    subscribe,
    unsubscribe,
    sendTest,
  };
})();
