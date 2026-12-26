/* Mobile QR Login Approval Screen Controller */
(function () {
  const { request, setCsrfToken } = window.SDApi;
  const params = new URLSearchParams(window.location.search);
  const token = params.get('token') || '';
  let stopCountdown = null;
  let inspectedMatchCode = null;

  function $(id) {
    return document.getElementById(id);
  }

  function showOnly(sectionId) {
    ['qrApproveLoading', 'qrApproveError', 'qrInlineLoginCard', 'qrApproveCard', 'qrApproveDone'].forEach(
      (id) => {
        $(id).hidden = id !== sectionId;
      }
    );
  }

  function showError(msg) {
    if (stopCountdown) stopCountdown();
    $('qrApproveErrorText').textContent = msg;
    showOnly('qrApproveError');
  }

  async function loadInspection(user) {
    try {
      const res = await request(`/api/auth/qr/inspect?token=${encodeURIComponent(token)}`);
      const d = res.data;
      inspectedMatchCode = d.matchCode;
      $('approveMatchCode').textContent = d.matchCode;
      $('approveUserEmail').textContent = user.email;
      $('approveBrowser').textContent = d.requesterBrowser;
      $('approveIp').textContent = d.requesterIp;
      $('approveActionBanner').hidden = true;
      showOnly('qrApproveCard');

      const remainMs = Math.max(0, Date.parse(d.expiresAt) - Date.now());
      stopCountdown = window.SDMotion.startCountdown({
        expiresAtMs: Date.parse(d.expiresAt),
        totalMs: Math.max(remainMs, 60000),
        barEl: $('approveProgressFill'),
        labelEl: $('approveCountdown'),
        onExpire: () => showError('This QR code expired before it was approved. Refresh the desktop login screen.'),
      });
    } catch (err) {
      showError(err.message || 'Unable to inspect QR code.');
    }
  }

  async function boot() {
    if (!token) {
      return showError('No QR verification token was provided in the link.');
    }
    try {
      const me = await request('/api/auth/me');
      if (!me.data?.authenticated) {
        showOnly('qrInlineLoginCard');
        return;
      }
      setCsrfToken(me.data.csrf_token);
      await loadInspection(me.data.user);
    } catch (err) {
      showError(err.message || 'Unable to check your sign-in state.');
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('qrInlineLoginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = $('qrInlineLoginError');
      errBox.hidden = true;
      const btn = $('qrInlineLoginBtn');
      btn.disabled = true;
      try {
        const res = await request('/api/auth/login', {
          method: 'POST',
          body: {
            identifier: $('qrLoginEmail').value.trim(),
            password: $('qrLoginPass').value,
          },
        });
        setCsrfToken(res.data.csrf_token);
        await loadInspection(res.data.user);
      } catch (err) {
        errBox.textContent = err.message;
        errBox.hidden = false;
      } finally {
        btn.disabled = false;
      }
    });

    $('approveConfirmBtn').addEventListener('click', async () => {
      const btn = $('approveConfirmBtn');
      const banner = $('approveActionBanner');
      banner.hidden = true;
      btn.disabled = true;
      try {
        await request('/api/auth/qr/approve', {
          method: 'POST',
          body: { token, match_code: inspectedMatchCode },
        });
        if (stopCountdown) stopCountdown();
        $('qrDoneTitle').textContent = 'Login Approved';
        $('qrDoneDesc').textContent = 'Your desktop browser is signing in automatically. You can close this tab.';
        showOnly('qrApproveDone');
      } catch (err) {
        banner.textContent = err.message;
        banner.hidden = false;
      } finally {
        btn.disabled = false;
      }
    });

    $('approveDenyBtn').addEventListener('click', async () => {
      const btn = $('approveDenyBtn');
      btn.disabled = true;
      try {
        await request('/api/auth/qr/deny', { method: 'POST', body: { token } });
        if (stopCountdown) stopCountdown();
        $('qrDoneTitle').textContent = 'Login Denied';
        $('qrDoneDesc').textContent = 'This QR login request has been cancelled safely.';
        showOnly('qrApproveDone');
      } catch (err) {
        showError(err.message);
      } finally {
        btn.disabled = false;
      }
    });

    boot();
  });
})();
