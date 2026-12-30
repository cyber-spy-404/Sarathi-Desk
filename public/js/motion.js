/* Declarative IntersectionObserver reveals, dynamic stagger, rAF KPI roll-up & countdown */
(function () {
  const prefersReduced = () =>
    Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  let sharedObserver = null;
  let visibilityObserver = null;

  function revealElement(el) {
    if (!el || !(el instanceof HTMLElement)) return;
    el.classList.add('is-visible');
    if (el.hasAttribute('data-stagger')) {
      const children = Array.from(el.children);
      children.forEach((child, idx) => {
        if (child instanceof HTMLElement) {
          child.style.transitionDelay = `${Math.min(idx * 40, 240)}ms`;
          child.classList.add('is-visible');
        }
      });
    }
  }

  function isInViewport(el) {
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.top < window.innerHeight + 40 && rect.bottom > -40;
  }

  function getObserver() {
    if (sharedObserver) return sharedObserver;
    if (!('IntersectionObserver' in window)) return null;
    sharedObserver = new IntersectionObserver(
      (entries, obs) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            revealElement(entry.target);
            obs.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.04, rootMargin: '0px 0px -16px 0px' }
    );
    return sharedObserver;
  }

  function initReveals(root = document) {
    const targets = Array.from(root.querySelectorAll('[data-animate]'));
    if (!targets.length) return;
    if (prefersReduced()) {
      targets.forEach(revealElement);
      return;
    }

    const obs = getObserver();
    for (const el of targets) {
      if (el.classList.contains('is-visible')) continue;
      if (el.closest('[hidden]')) continue;
      if (!obs || isInViewport(el)) {
        revealElement(el);
      } else {
        obs.observe(el);
      }
    }
  }

  function refreshReveals(root = document) {
    window.requestAnimationFrame(() => initReveals(root));
  }

  /**
   * Watches `hidden` attribute removals so newly shown sections (dashboard,
   * admin workspace, QR approval cards) reveal smoothly with zero manual glue.
   */
  function watchHiddenToggles() {
    if (visibilityObserver || !('MutationObserver' in window)) return;
    visibilityObserver = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === 'attributes' && m.attributeName === 'hidden') {
          const target = m.target;
          if (target instanceof HTMLElement && !target.hidden) {
            if (target.hasAttribute('data-animate')) {
              target.classList.remove('is-visible');
            }
            refreshReveals(target.parentElement || document);
          }
        }
      }
    });
    visibilityObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ['hidden'],
      subtree: true,
    });
  }

  /**
   * Assigns lightweight capped CSS entrance stagger indices (`--sd-i`) to items.
   * Never runs during continuous search filtering so typing stays instant.
   */
  function staggerChildren(container, selector = null, { skip = false } = {}) {
    if (!container || skip || prefersReduced()) return;
    const nodes = selector
      ? Array.from(container.querySelectorAll(selector))
      : Array.from(container.children);
    nodes.forEach((node, idx) => {
      if (!(node instanceof HTMLElement)) return;
      node.style.setProperty('--sd-i', String(Math.min(idx, 7)));
      node.classList.add('sd-stagger-item');
    });
  }

  /**
   * Smooth rAF-locked numeric roll-up for KPIs and wallet balances.
   * Always stops cleanly at the exact target value; instant under reduced motion.
   */
  const activeCounts = new WeakMap();

  function animateNumber(el, targetValue, { formatter = (v) => String(Math.round(v)), durationMs = 320 } = {}) {
    if (!el) return;
    const to = Number(targetValue);
    if (!Number.isFinite(to)) return;

    const prevRaf = activeCounts.get(el);
    if (prevRaf) window.cancelAnimationFrame(prevRaf);

    const prevVal = Number(el.dataset.sdNum);
    el.dataset.sdNum = String(to);

    if (prefersReduced() || !Number.isFinite(prevVal) || Math.abs(prevVal - to) < 0.005) {
      el.textContent = formatter(to);
      return;
    }

    const startTime = performance.now();
    const diff = to - prevVal;

    function step(now) {
      const elapsed = now - startTime;
      const t = Math.min(1, elapsed / durationMs);
      // Cubic ease-out matching --ease-spring feel.
      const eased = 1 - Math.pow(1 - t, 3);
      if (t >= 1) {
        el.textContent = formatter(to);
        activeCounts.delete(el);
        return;
      }
      el.textContent = formatter(prevVal + diff * eased);
      const id = window.requestAnimationFrame(step);
      activeCounts.set(el, id);
    }

    const id = window.requestAnimationFrame(step);
    activeCounts.set(el, id);
  }

  /**
   * Locks a countdown text + scaleX progress bar strictly to requestAnimationFrame.
   */
  function startCountdown({ expiresAtMs, totalMs, barEl, labelEl, onExpire }) {
    let rafId = 0;
    let stopped = false;

    function tick() {
      if (stopped) return;
      const remainMs = Math.max(0, expiresAtMs - Date.now());
      const ratio = totalMs > 0 ? Math.min(1, remainMs / totalMs) : 0;
      if (barEl) {
        barEl.style.transform = `scaleX(${ratio.toFixed(4)})`;
      }
      if (labelEl) {
        const secs = Math.ceil(remainMs / 1000);
        labelEl.textContent = secs > 0 ? `Expires in ${secs}s` : 'Rotating code…';
      }
      if (remainMs <= 0) {
        stopped = true;
        if (typeof onExpire === 'function') onExpire();
        return;
      }
      rafId = window.requestAnimationFrame(tick);
    }

    rafId = window.requestAnimationFrame(tick);
    return function stop() {
      stopped = true;
      window.cancelAnimationFrame(rafId);
    };
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const boundPwForms = new WeakSet();

  function buildEyeSvg(isVisible) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.9');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');

    if (isVisible) {
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', 'M17.94 17.94A10.94 10.94 0 0 1 12 19c-6.4 0-10-7-10-7a18.4 18.4 0 0 1 5.06-5.94M9.9 4.24A10.4 10.4 0 0 1 12 4c6.4 0 10 7 10 7a18.5 18.5 0 0 1-2.16 3.19M14.12 14.12a3 3 0 1 1-4.24-4.24M1 1l22 22');
      svg.appendChild(p);
    } else {
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z');
      const c = document.createElementNS(SVG_NS, 'circle');
      c.setAttribute('cx', '12');
      c.setAttribute('cy', '12');
      c.setAttribute('r', '3');
      svg.appendChild(p);
      svg.appendChild(c);
    }
    return svg;
  }

  function enhancePasswordFields(root = document) {
    const inputs = Array.from(root.querySelectorAll('input[type="password"]'));
    for (const input of inputs) {
      if (!(input instanceof HTMLInputElement)) continue;
      if (input.dataset.pwToggleInit === '1' || input.closest('.password-field')) continue;
      const parent = input.parentNode;
      if (!parent) continue;

      input.dataset.pwToggleInit = '1';
      const wrap = document.createElement('div');
      wrap.className = 'password-field';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'password-toggle';
      btn.setAttribute('aria-label', 'Show password');
      btn.setAttribute('aria-pressed', 'false');
      btn.title = 'Show password';
      if (input.id) btn.setAttribute('aria-controls', input.id);
      btn.appendChild(buildEyeSvg(false));

      const applyState = (show) => {
        input.type = show ? 'text' : 'password';
        btn.setAttribute('aria-pressed', show ? 'true' : 'false');
        const label = show ? 'Hide password' : 'Show password';
        btn.setAttribute('aria-label', label);
        btn.title = label;
        btn.replaceChildren(buildEyeSvg(show));
      };

      btn.addEventListener('click', () => {
        const show = input.type === 'password';
        let start = null;
        let end = null;
        try {
          start = input.selectionStart;
          end = input.selectionEnd;
        } catch {
          // Ignore inputs that do not expose selection range.
        }
        applyState(show);
        input.focus({ preventScroll: true });
        if (typeof start === 'number' && typeof end === 'number') {
          try {
            input.setSelectionRange(start, end);
          } catch {
            // Safe ignore.
          }
        }
      });

      parent.insertBefore(wrap, input);
      wrap.appendChild(input);
      wrap.appendChild(btn);

      // Security hygiene: re-mask revealed passwords on form submit or reset without stealing focus.
      const form = input.form;
      if (form && !boundPwForms.has(form)) {
        boundPwForms.add(form);
        const maskAll = () => {
          form.querySelectorAll('.password-field').forEach((w) => {
            const inp = w.querySelector('input');
            const tb = w.querySelector('.password-toggle');
            if (inp && tb && inp.type === 'text') {
              inp.type = 'password';
              tb.setAttribute('aria-pressed', 'false');
              tb.setAttribute('aria-label', 'Show password');
              tb.title = 'Show password';
              tb.replaceChildren(buildEyeSvg(false));
            }
          });
        };
        form.addEventListener('submit', maskAll);
        form.addEventListener('reset', maskAll);
      }
    }
  }

  // Preserve and restore scroll position across page reloads even when content renders asynchronously.
  const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
  let scrollRestoring = false;

  function getNavigationType() {
    try {
      const nav = performance.getEntriesByType && performance.getEntriesByType('navigation')[0];
      if (nav && nav.type) return nav.type;
      if (performance.navigation && performance.navigation.type === 1) return 'reload';
    } catch {
      // Ignore unsupported Performance API errors.
    }
    return 'navigate';
  }

  function instantScrollTo(y) {
    try {
      window.scrollTo({ top: y, behavior: 'instant' });
    } catch {
      window.scrollTo(0, y);
    }
  }

  function initScrollPersistence() {
    const key = `sd_scroll:${window.location.pathname}${window.location.search}`;
    const navType = getNavigationType();
    let savedY = 0;
    try {
      const raw = window.sessionStorage.getItem(key);
      if (raw !== null) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed) && parsed > 0) savedY = Math.round(parsed);
      }
    } catch {
      return;
    }

    let saveTimer = null;
    const writeScroll = () => {
      if (scrollRestoring) return;
      try {
        const y = Math.max(0, Math.round(window.scrollY || window.pageYOffset || 0));
        window.sessionStorage.setItem(key, String(y));
      } catch {
        // Ignore storage quota/access errors.
      }
    };
    const scheduleSave = () => {
      if (scrollRestoring || saveTimer !== null) return;
      saveTimer = window.setTimeout(() => {
        saveTimer = null;
        writeScroll();
      }, 120);
    };

    window.addEventListener('scroll', scheduleSave, { passive: true });
    window.addEventListener('pagehide', writeScroll);
    window.addEventListener('beforeunload', writeScroll);

    if (navType !== 'reload' || savedY <= 0) {
      return;
    }

    scrollRestoring = true;
    try {
      if ('scrollRestoration' in window.history) {
        window.history.scrollRestoration = 'manual';
      }
    } catch {
      // Ignore history API restrictions.
    }

    let resizeObs = null;
    let timeoutId = null;
    let rafId = 0;

    const cleanupListeners = () => {
      window.removeEventListener('wheel', onUserInteract);
      window.removeEventListener('touchstart', onUserInteract);
      window.removeEventListener('pointerdown', onUserInteract);
      window.removeEventListener('keydown', onUserKey);
      window.removeEventListener('load', scheduleAttempt);
    };

    const finishRestore = () => {
      if (!scrollRestoring) return;
      scrollRestoring = false;
      if (resizeObs) {
        resizeObs.disconnect();
        resizeObs = null;
      }
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
        timeoutId = null;
      }
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      cleanupListeners();
      refreshReveals(document);
    };

    const attemptRestore = () => {
      rafId = 0;
      if (!scrollRestoring) return;
      const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      const target = Math.min(savedY, maxScroll);
      if (target > 0) instantScrollTo(target);
      if (maxScroll >= savedY - 2) {
        instantScrollTo(savedY);
        finishRestore();
      }
    };

    function scheduleAttempt() {
      if (!scrollRestoring || rafId) return;
      rafId = window.requestAnimationFrame(attemptRestore);
    }

    function onUserInteract() {
      finishRestore();
    }

    function onUserKey(ev) {
      if (SCROLL_KEYS.has(ev.key)) finishRestore();
    }

    window.addEventListener('wheel', onUserInteract, { passive: true });
    window.addEventListener('touchstart', onUserInteract, { passive: true });
    window.addEventListener('pointerdown', onUserInteract, { passive: true });
    window.addEventListener('keydown', onUserKey, { passive: true });
    window.addEventListener('load', scheduleAttempt);

    if ('ResizeObserver' in window) {
      resizeObs = new ResizeObserver(scheduleAttempt);
      resizeObs.observe(document.documentElement);
    }

    timeoutId = window.setTimeout(() => {
      if (!scrollRestoring) return;
      const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      if (maxScroll > 0) instantScrollTo(Math.min(savedY, maxScroll));
      finishRestore();
    }, 4000);

    scheduleAttempt();
  }

  // Mark document motion-ready only when JS loads successfully.
  document.documentElement.classList.add('sd-motion-ready');
  initScrollPersistence();

  window.SDMotion = {
    initReveals,
    refreshReveals,
    staggerChildren,
    animateNumber,
    startCountdown,
    enhancePasswordFields,
    prefersReduced,
    isRestoringScroll: () => scrollRestoring,
  };

  document.addEventListener('DOMContentLoaded', () => {
    enhancePasswordFields(document);
    initReveals(document);
    watchHiddenToggles();
  });
})();
