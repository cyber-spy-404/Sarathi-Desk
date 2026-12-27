/* PWA Service Worker registration & Add-to-Home-Screen / Install banner (CSP-safe, zero innerHTML).
 * Uses sessionStorage (never localStorage) for same-session dismissal.
 */
(function () {
  const DISMISS_KEY = 'sd_pwa_dismissed';
  let deferredPrompt = null;
  let bannerEl = null;

  function isStandalone() {
    try {
      return (
        window.matchMedia('(display-mode: standalone)').matches ||
        window.navigator.standalone === true
      );
    } catch {
      return false;
    }
  }

  function isIosSafari() {
    const ua = String(navigator.userAgent || '');
    const isIos = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isOtherIosBrowser = /CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
    return isIos && !isOtherIosBrowser;
  }

  function isDismissed() {
    try {
      return window.sessionStorage.getItem(DISMISS_KEY) === '1';
    } catch {
      return false;
    }
  }

  function markDismissed() {
    try {
      window.sessionStorage.setItem(DISMISS_KEY, '1');
    } catch {
      // Ignore storage restrictions.
    }
  }

  function removeBanner() {
    if (bannerEl && bannerEl.parentNode) {
      bannerEl.classList.remove('is-visible');
      const node = bannerEl;
      bannerEl = null;
      window.setTimeout(() => {
        if (node.parentNode) node.parentNode.removeChild(node);
      }, 180);
    }
  }

  function makeEl(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'text') node.textContent = String(v);
        else if (k === 'class') node.className = String(v);
        else if (k === 'onClick' && typeof v === 'function') node.addEventListener('click', v);
        else node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    if (Array.isArray(children)) {
      for (const c of children) {
        if (c) node.appendChild(c);
      }
    }
    return node;
  }

  function showInstallBanner({ mode }) {
    if (isStandalone() || isDismissed() || bannerEl) return;
    if (!document.body) return;

    const icon = makeEl('img', {
      src: '/icon-192.png',
      alt: 'Amar Sarathi',
      width: '40',
      height: '40',
      class: 'pwa-install-icon',
    });

    const isIos = mode === 'ios';
    const copy = makeEl('div', { class: 'pwa-install-copy' }, [
      makeEl('div', { class: 'pwa-install-title', text: 'Install Amar Sarathi' }),
      makeEl('div', {
        class: 'pwa-install-desc',
        text: isIos
          ? 'Tap Share, then "Add to Home Screen" for quick app access.'
          : 'Add to your home screen for instant, full-screen access.',
      }),
    ]);

    const actions = makeEl('div', { class: 'pwa-install-actions' }, [
      !isIos
        ? makeEl('button', {
            type: 'button',
            class: 'btn btn-primary btn-sm pwa-install-btn',
            text: 'Install App',
            onClick: async () => {
              if (!deferredPrompt) return;
              const promptEvt = deferredPrompt;
              deferredPrompt = null;
              try {
                await promptEvt.prompt();
                const choice = await promptEvt.userChoice;
                if (choice && choice.outcome === 'accepted') {
                  removeBanner();
                  if (window.SDApi && window.SDApi.toast) {
                    window.SDApi.toast('Amar Sarathi installed!', 'success', 4000);
                  }
                } else {
                  markDismissed();
                  removeBanner();
                }
              } catch {
                removeBanner();
              }
            },
          })
        : null,
      makeEl('button', {
        type: 'button',
        class: 'btn btn-ghost btn-sm pwa-dismiss-btn',
        'aria-label': 'Dismiss install prompt',
        text: isIos ? 'Got it' : 'Not now',
        onClick: () => {
          markDismissed();
          removeBanner();
        },
      }),
    ]);

    bannerEl = makeEl('aside', {
      id: 'pwaInstallBanner',
      class: 'pwa-install-banner',
      role: 'region',
      'aria-label': 'Install Amar Sarathi app',
    }, [icon, copy, actions]);

    document.body.appendChild(bannerEl);
    window.requestAnimationFrame(() => {
      if (bannerEl) bannerEl.classList.add('is-visible');
    });
  }

  // Register minimal static-only service worker on secure origins (HTTPS or localhost).
  if (
    'serviceWorker' in navigator &&
    (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')
  ) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
    });
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    showInstallBanner({ mode: 'prompt' });
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    removeBanner();
    if (window.SDApi && window.SDApi.toast) {
      window.SDApi.toast('App installed! Open Amar Sarathi from your home screen.', 'success', 4500);
    }
  });

  // iOS Safari never emits beforeinstallprompt — show a clean Add to Home Screen guide on open.
  if (isIosSafari() && !isStandalone()) {
    window.addEventListener('DOMContentLoaded', () => {
      window.setTimeout(() => showInstallBanner({ mode: 'ios' }), 350);
    });
  }
})();
