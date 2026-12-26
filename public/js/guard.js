/* Lightweight client-side UI deterrent matching PrimeAPI ergonomics.
 * NOTE: Client-side checks cannot replace server-side authorization, validation, or signatures.
 * Intentionally preserves copy/paste and keyboard navigation inside form fields.
 */
(function () {
  // Re-enabled for hardened production security (keeps editable form fields usable).
  const DEVTOOLS_GUARD_ENABLED = true;
  if (!DEVTOOLS_GUARD_ENABLED) return;

  function isEditableTarget(el) {
    if (!el || !(el instanceof HTMLElement)) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  document.addEventListener('contextmenu', (e) => {
    if (isEditableTarget(e.target)) return;
    e.preventDefault();
  });

  document.addEventListener('dragstart', (e) => {
    if (e.target instanceof HTMLImageElement) e.preventDefault();
  });

  document.addEventListener('keydown', (e) => {
    const key = String(e.key || '').toUpperCase();
    const ctrlOrCmd = e.ctrlKey || e.metaKey;
    if (key === 'F12') {
      e.preventDefault();
      return;
    }
    if (ctrlOrCmd && e.shiftKey && ['I', 'J', 'C', 'K'].includes(key)) {
      e.preventDefault();
      return;
    }
    if (ctrlOrCmd && !e.shiftKey && ['U', 'S'].includes(key)) {
      e.preventDefault();
    }
  });
})();
