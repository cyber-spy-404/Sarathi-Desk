/* Zero-FOUC theme initializer & cross-tab synchronized theme toggle (CSP-safe external script) */
(function () {
  const STORAGE_KEY = 'sarathidesk_theme';

  function getPreferredTheme() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {
      // Ignore storage access errors.
    }
    return 'light';
  }

  function applyTheme(theme, suppressTransition) {
    const root = document.documentElement;
    if (suppressTransition) {
      root.classList.add('theme-switching');
    }
    root.setAttribute('data-theme', theme);
    if (suppressTransition) {
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => root.classList.remove('theme-switching'));
      });
    }
    const buttons = document.querySelectorAll('[data-theme-toggle]');
    for (const btn of buttons) {
      const next = theme === 'dark' ? 'light' : 'dark';
      btn.setAttribute('aria-label', `Switch to ${next} theme`);
      btn.setAttribute('title', `Switch to ${next} theme`);
      btn.setAttribute('data-current-theme', theme);
    }
  }

  // Run immediately in <head> before paint to eliminate FOUC.
  applyTheme(getPreferredTheme(), false);

  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY && (e.newValue === 'light' || e.newValue === 'dark')) {
      applyTheme(e.newValue, true);
    }
  });

  document.addEventListener('DOMContentLoaded', () => {
    applyTheme(document.documentElement.getAttribute('data-theme') || getPreferredTheme(), false);
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-theme-toggle]');
      if (!btn) return;
      const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
      const next = cur === 'dark' ? 'light' : 'dark';
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // Ignore.
      }
      applyTheme(next, true);
    });
  });
})();
