/* Lightweight client-side UI deterrent matching PrimeAPI ergonomics.
 * NOTE: Client-side checks cannot replace server-side authorization, validation, or signatures.
 * Blocks right-click globally (including form fields) while preserving keyboard copy/paste and navigation.
 */
(function () {
  // Re-enabled for hardened production security (keyboard copy/paste inside inputs stays enabled).
  const DEVTOOLS_GUARD_ENABLED = true;
  if (!DEVTOOLS_GUARD_ENABLED) return;

  document.addEventListener('contextmenu', (e) => {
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
