/* Standalone minimal Admin Sign-In controller (no admin endpoints or dashboard code exposed) */
(function () {
  const { request } = window.SDApi;

  document.addEventListener('DOMContentLoaded', () => {
    const form = document.getElementById('adminLoginForm');
    const errBox = document.getElementById('adminLoginError');
    const btn = document.getElementById('adminLoginSubmit');

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errBox.hidden = true;
      btn.disabled = true;
      try {
        await request('/api/admin-auth/login', {
          method: 'POST',
          body: {
            identifier: document.getElementById('adminEmail').value.trim(),
            password: document.getElementById('adminPass').value,
          },
        });
        window.location.replace('/admin');
      } catch (err) {
        errBox.textContent = err.message || 'Access denied.';
        errBox.hidden = false;
      } finally {
        btn.disabled = false;
      }
    });
  });
})();
