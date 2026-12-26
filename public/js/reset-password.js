/* Standalone Forgot Password reset-link consumer (CSP-safe) */
(function () {
  const { request } = window.SDApi;

  function $(id) {
    return document.getElementById(id);
  }

  function showOnly(id) {
    ['resetLoading', 'resetInvalidCard', 'resetFormCard', 'resetSuccessCard'].forEach((k) => {
      const node = $(k);
      if (node) node.hidden = k !== id;
    });
  }

  document.addEventListener('DOMContentLoaded', async () => {
    const params = new URLSearchParams(window.location.search);
    const token = (params.get('token') || '').trim();

    if (!token) {
      $('resetInvalidText').textContent = 'No reset token was provided. Request a new password reset link from the Sign In page.';
      showOnly('resetInvalidCard');
      return;
    }

    try {
      await request(`/api/auth/reset-password/check?token=${encodeURIComponent(token)}`);
      showOnly('resetFormCard');
    } catch (err) {
      $('resetInvalidText').textContent = err.message || 'This reset link is invalid or has expired.';
      showOnly('resetInvalidCard');
      return;
    }

    $('resetPasswordForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = $('resetFormError');
      errBox.hidden = true;
      const password = $('newPassword').value;
      const confirmPassword = $('confirmNewPassword').value;

      if (password.length < 8) {
        errBox.textContent = 'New password must be at least 8 characters long.';
        errBox.hidden = false;
        return;
      }
      if (password !== confirmPassword) {
        errBox.textContent = 'Passwords do not match.';
        errBox.hidden = false;
        return;
      }

      const btn = $('resetSubmitBtn');
      btn.disabled = true;
      try {
        await request('/api/auth/reset-password', {
          method: 'POST',
          body: { token, password, confirm_password: confirmPassword },
        });
        showOnly('resetSuccessCard');
      } catch (err) {
        errBox.textContent = err.message || 'Could not update password.';
        errBox.hidden = false;
      } finally {
        btn.disabled = false;
      }
    });
  });
})();
