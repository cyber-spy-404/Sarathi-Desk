/* SarathiDesk Admin Operations Console (CSP-safe, zero innerHTML) */
(function () {
  const { request, setCsrfToken, toast } = window.SDApi;
  const { el, clear, formatInr, formatIst, statusBadge, renderInputChips, renderServiceResponseDetails, renderEmptyState, openModal, closeModal, enableMobileCards } = window.SDUi;

  const state = {
    user: null,
    mode: 'mock',
    primeapiTopupUrl: 'https://primeapi.site/public/client/add_money',
    orders: [],
    serviceOrders: [],
    manualQueue: [],
    manualLlOrders: [],
    quickChecks: [],
    topups: [],
    resets: [],
  };

  function openPrimeApiTopup() {
    if (state.mode === 'live') {
      window.open(state.primeapiTopupUrl, '_blank', 'noopener,noreferrer');
      toast('Opened PrimeAPI Add Money in a new tab. Click Refresh Data after topping up.', 'info', 5500);
      return;
    }
    const amtInput = el('input', {
      class: 'input mono',
      type: 'number',
      min: '1',
      max: '100000',
      step: '1',
      value: '500',
      required: true,
    });
    const submitBtn = el('button', { type: 'submit', class: 'btn btn-primary btn-block', text: 'Add to Sandbox PrimeAPI Wallet' });
    const presets = el(
      'div',
      { class: 'preset-chips' },
      ...[500, 1000, 2000, 5000].map((v) =>
        el('button', {
          type: 'button',
          class: 'preset-chip',
          text: formatInr(v),
          onClick: () => {
            amtInput.value = String(v);
          },
        })
      )
    );
    const form = el(
      'form',
      {
        class: 'stack',
        onSubmit: async (e) => {
          e.preventDefault();
          submitBtn.disabled = true;
          try {
            const res = await request('/api/admin/primeapi/sandbox-topup', {
              method: 'POST',
              body: { amount: Number(amtInput.value) },
            });
            closeModal();
            toast(`Added ${formatInr(res.data.added_inr)} to Sandbox PrimeAPI wallet. Balance: ${formatInr(res.data.balance_inr)}`, 'success');
            refreshAll();
          } catch (err) {
            toast(err.message, 'danger');
            submitBtn.disabled = false;
          }
        },
      },
      el('div', { class: 'banner banner-info', text: 'Sandbox mode: adds test funds to the local mock PrimeAPI wallet. In Live mode this button opens primeapi.site/public/client/add_money.' }),
      el('div', { class: 'field' }, el('label', { class: 'field-label', text: 'Amount (₹)' }), amtInput),
      presets,
      submitBtn
    );
    openModal({
      title: 'Top Up PrimeAPI Balance (Sandbox)',
      bodyNodes: [form],
      footerNodes: [el('button', { type: 'button', class: 'btn btn-secondary', text: 'Close', onClick: () => closeModal() })],
    });
  }

  function openUserWalletModal(u) {
    const typeSelect = el(
      'select',
      { class: 'select' },
      el('option', { value: 'credit', text: 'Top Up / Credit (+)' }),
      el('option', { value: 'debit', text: 'Deduct / Debit (-)' })
    );
    const amtInput = el('input', {
      class: 'input mono',
      type: 'number',
      min: '1',
      max: '100000',
      step: '1',
      value: '500',
      required: true,
    });
    const noteInput = el('input', {
      class: 'input',
      type: 'text',
      maxlength: '200',
      placeholder: 'e.g. Direct UPI / cash deposit verified',
    });
    const errBanner = el('div', { class: 'banner banner-danger', role: 'alert', hidden: true });
    const submitBtn = el('button', { type: 'submit', class: 'btn btn-primary btn-block', text: 'Apply Balance Update' });
    const presets = el(
      'div',
      { class: 'preset-chips' },
      ...[100, 500, 1000, 2000].map((v) =>
        el('button', {
          type: 'button',
          class: 'preset-chip',
          text: formatInr(v),
          onClick: () => {
            amtInput.value = String(v);
          },
        })
      )
    );
    const form = el(
      'form',
      {
        class: 'stack',
        onSubmit: async (e) => {
          e.preventDefault();
          errBanner.hidden = true;
          submitBtn.disabled = true;
          try {
            const res = await request(`/api/admin/users/${u.id}/wallet-adjust`, {
              method: 'POST',
              body: {
                type: typeSelect.value,
                amount: Number(amtInput.value),
                note: noteInput.value.trim(),
              },
            });
            closeModal();
            toast(
              `${typeSelect.value === 'credit' ? 'Credited' : 'Deducted'} ${formatInr(res.data.amount_inr)} for ${u.name}. New balance: ${formatInr(res.data.balance_inr)}`,
              'success'
            );
            loadUsers();
            refreshAll();
          } catch (err) {
            errBanner.textContent = err.message;
            errBanner.hidden = false;
            submitBtn.disabled = false;
          }
        },
      },
      errBanner,
      el('div', { class: 'banner banner-info', text: `Current balance: ${formatInr(u.wallet_balance_inr || 0)}` }),
      el('div', { class: 'form-grid form-grid-2' },
        el('div', { class: 'field' }, el('label', { class: 'field-label', text: 'Action' }), typeSelect),
        el('div', { class: 'field' }, el('label', { class: 'field-label', text: 'Amount (₹)' }), amtInput)
      ),
      presets,
      el('div', { class: 'field' }, el('label', { class: 'field-label', text: 'Reason / Reference Note' }), noteInput),
      submitBtn
    );
    openModal({
      title: `Wallet Top-Up — ${u.name}`,
      subtitle: `${u.email} • Recorded immutably as ADMIN_ADJUST`,
      bodyNodes: [form],
      footerNodes: [el('button', { type: 'button', class: 'btn btn-secondary', text: 'Close', onClick: () => closeModal() })],
    });
  }

  function $(id) {
    return document.getElementById(id);
  }

  function showGate() {
    window.location.replace('/admin');
  }

  const SOUND_MUTED_KEY = 'sd_adm_sound_muted';
  const SEEN_PAUSE_EVENT_KEY = 'sd_adm_seen_pause_event';
  const DISMISSED_PAUSE_EVENT_KEY = 'sd_adm_dismissed_pause_event';
  const SEEN_PAYMENT_KEYS_KEY = 'sd_adm_seen_payment_keys';
  const DISMISSED_PAYMENT_KEY = 'sd_adm_dismissed_payment_key';
  let alertAudioCtx = null;
  let alertsPollTimer = null;
  let hasBaselineAlertCheck = false;

  function isAlertSoundMuted() {
    try {
      return localStorage.getItem(SOUND_MUTED_KEY) === '1';
    } catch {
      return false;
    }
  }

  function unlockAlertAudio() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      if (!alertAudioCtx) alertAudioCtx = new AC();
      if (alertAudioCtx.state === 'suspended') alertAudioCtx.resume().catch(() => {});
      return alertAudioCtx;
    } catch {
      return null;
    }
  }

  function playChimeNotes(notes, type = 'triangle', peakGain = 0.14) {
    if (isAlertSoundMuted()) return;
    try {
      const ctx = unlockAlertAudio();
      if (!ctx) return;
      const now = ctx.currentTime;
      for (const [freq, startOffset, dur] of notes) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, now + startOffset);
        gain.gain.setValueAtTime(0.0001, now + startOffset);
        gain.gain.exponentialRampToValueAtTime(peakGain, now + startOffset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + startOffset);
        osc.stop(now + startOffset + dur + 0.02);
      }
    } catch {
      // Ignore Web Audio blocks when no user gesture has occurred yet.
    }
  }

  function playProviderPauseChime() {
    playChimeNotes(
      [
        [880, 0, 0.16],
        [1174.66, 0.14, 0.2],
      ],
      'triangle',
      0.14
    );
  }

  function playPaymentRequestChime() {
    playChimeNotes(
      [
        [1046.5, 0, 0.14],
        [1318.51, 0.11, 0.16],
        [1567.98, 0.22, 0.24],
      ],
      'sine',
      0.18
    );
  }

  function readSeenPaymentKeys() {
    try {
      const raw = localStorage.getItem(SEEN_PAYMENT_KEYS_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((k) => typeof k === 'string') : [];
    } catch {
      return [];
    }
  }

  function saveSeenPaymentKeys(keys) {
    try {
      const unique = Array.from(new Set(keys)).slice(-200);
      localStorage.setItem(SEEN_PAYMENT_KEYS_KEY, JSON.stringify(unique));
    } catch {
      // Ignore storage errors.
    }
  }

  function formatPaymentKindLabel(kind) {
    if (kind === 'wallet_topup') return 'Wallet Top-up';
    if (kind === 'll_order') return 'LL Exam Payment';
    if (kind === 'password_reset') return 'Password Reset Payment';
    return 'Payment Request';
  }

  function renderPendingPaymentBanner(pending) {
    const banner = $('pendingPaymentBanner');
    if (!banner) return;
    clear(banner);
    const total = Number(pending?.total_count || 0);
    const latestKey = pending?.latest_key ? String(pending.latest_key) : '';
    let dismissedKey = '';
    try {
      dismissedKey = localStorage.getItem(DISMISSED_PAYMENT_KEY) || '';
    } catch {
      dismissedKey = '';
    }
    if (total <= 0 || (latestKey && dismissedKey === latestKey)) {
      banner.hidden = true;
      return;
    }

    const parts = [];
    const topupsCount = Number(pending?.wallet_topups_count || 0);
    const ordersCount = Number(pending?.orders_count || 0);
    const resetsCount = Number(pending?.resets_count || 0);
    if (topupsCount > 0) parts.push(`${topupsCount} Wallet Top-up${topupsCount === 1 ? '' : 's'}`);
    if (ordersCount > 0) parts.push(`${ordersCount} Order Payment${ordersCount === 1 ? '' : 's'}`);
    if (resetsCount > 0) parts.push(`${resetsCount} Password Reset${resetsCount === 1 ? '' : 's'}`);

    const actions = [];
    if (topupsCount > 0) {
      actions.push(
        el('button', {
          type: 'button',
          class: 'btn btn-secondary btn-sm',
          text: 'Wallet Top-ups',
          onClick: () => {
            const tab = $('admTabTopups');
            if (tab) tab.click();
          },
        })
      );
    }
    if (ordersCount > 0) {
      actions.push(
        el('button', {
          type: 'button',
          class: 'btn btn-secondary btn-sm',
          text: 'Payment Queue',
          onClick: () => {
            const tab = $('admTabQueue');
            if (tab) tab.click();
          },
        })
      );
    }
    if (resetsCount > 0) {
      actions.push(
        el('button', {
          type: 'button',
          class: 'btn btn-secondary btn-sm',
          text: 'Password Resets',
          onClick: () => {
            const tab = $('admTabResets');
            if (tab) tab.click();
          },
        })
      );
    }
    actions.push(
      el('button', {
        type: 'button',
        class: 'btn btn-ghost btn-sm',
        text: 'Dismiss',
        onClick: () => {
          try {
            if (latestKey) localStorage.setItem(DISMISSED_PAYMENT_KEY, latestKey);
          } catch {
            // Ignore storage errors.
          }
          banner.hidden = true;
        },
      })
    );

    banner.appendChild(
      el(
        'div',
        { class: 'row-between', style: 'gap:10px;flex-wrap:wrap;width:100%;align-items:center;' },
        el('span', {
          text: `Payment verification needed: ${parts.join(' · ') || `${total} pending request${total === 1 ? '' : 's'}`}.`,
        }),
        el('div', { class: 'cell-actions' }, ...actions)
      )
    );
    banner.hidden = false;
  }

  function syncSoundToggleUi() {
    const btn = $('admAlertsSoundBtn');
    if (!btn) return;
    const muted = isAlertSoundMuted();
    btn.textContent = muted ? 'Alerts: Muted' : 'Alerts: On';
    btn.setAttribute('aria-pressed', muted ? 'false' : 'true');
  }

  async function syncPushUi() {
    const pushBtn = $('admPushBtn');
    const testBtn = $('admPushTestBtn');
    if (!pushBtn) return;
    if (!window.SDPush || !window.SDPush.isSupported()) {
      pushBtn.textContent = 'Push N/A';
      pushBtn.disabled = true;
      pushBtn.setAttribute('aria-pressed', 'false');
      if (testBtn) testBtn.hidden = true;
      return;
    }
    const st = await window.SDPush.getState();
    pushBtn.disabled = false;
    if (st.subscribed) {
      pushBtn.textContent = 'Push: On';
      pushBtn.setAttribute('aria-pressed', 'true');
      pushBtn.title = 'Background push notifications active (click to turn off)';
      if (testBtn) testBtn.hidden = false;
    } else if (st.permission === 'denied') {
      pushBtn.textContent = 'Push Blocked';
      pushBtn.setAttribute('aria-pressed', 'false');
      pushBtn.title = 'Allow notifications in browser site settings to receive background alerts';
      if (testBtn) testBtn.hidden = true;
    } else {
      pushBtn.textContent = 'Enable Push';
      pushBtn.setAttribute('aria-pressed', 'false');
      pushBtn.title = 'Enable background push notifications even when this tab is closed';
      if (testBtn) testBtn.hidden = true;
    }
  }

  function applyAdminTabFromUrl(urlStr) {
    try {
      const parsed = new URL(urlStr || window.location.href, window.location.origin);
      const tab = (parsed.searchParams.get('tab') || '').toLowerCase();
      const map = {
        queue: 'admTabQueue',
        manual: 'admTabManual',
        topups: 'admTabTopups',
        orders: 'admTabOrders',
        resets: 'admTabResets',
        settings: 'admTabSettings',
        catalog: 'admTabCatalog',
        audit: 'admTabAudit',
        users: 'admTabUsers',
      };
      const btnId = map[tab];
      if (btnId && $(btnId)) $(btnId).click();
    } catch {
      // Ignore malformed URLs.
    }
  }

  function renderUpstreamManualBanner(data) {
    const banner = $('upstreamManualBanner');
    if (!banner) return;
    clear(banner);
    const offline = Array.isArray(data?.offline_manual_services) ? data.offline_manual_services : [];
    const eventId = data?.latest_switched_event_id ? String(data.latest_switched_event_id) : '';
    let dismissedId = '';
    try {
      dismissedId = localStorage.getItem(DISMISSED_PAUSE_EVENT_KEY) || '';
    } catch {
      dismissedId = '';
    }
    if (!offline.length || (eventId && dismissedId === eventId)) {
      banner.hidden = true;
      return;
    }

    const previewNames = offline.slice(0, 4).map((s) => s.name || s.slug).join(', ');
    const extra = offline.length > 4 ? ` +${offline.length - 4} more` : '';
    banner.appendChild(
      el(
        'div',
        { class: 'row-between', style: 'gap:10px;flex-wrap:wrap;width:100%;align-items:center;' },
        el(
          'span',
          {
            text: `Auto-switched to Manual Desk: ${previewNames}${extra}. Orders stay open and route to Manual Queue until you switch back to API.`,
          }
        ),
        el(
          'div',
          { class: 'cell-actions' },
          el('button', {
            type: 'button',
            class: 'btn btn-secondary btn-sm',
            text: 'Service Catalog',
            onClick: () => {
              const tab = $('admTabCatalog');
              if (tab) tab.click();
            },
          }),
          el('button', {
            type: 'button',
            class: 'btn btn-ghost btn-sm',
            text: 'Dismiss',
            onClick: () => {
              try {
                if (eventId) localStorage.setItem(DISMISSED_PAUSE_EVENT_KEY, eventId);
              } catch {
                // Ignore storage errors.
              }
              banner.hidden = true;
            },
          })
        )
      )
    );
    banner.hidden = false;
  }

  async function checkProviderAlerts() {
    if (!state.user) return;
    try {
      const res = await request('/api/admin/alerts');
      const data = res.data || {};
      const wasBaseline = hasBaselineAlertCheck;
      hasBaselineAlertCheck = true;

      renderUpstreamManualBanner(data);

      const pending = data.pending_payments || null;
      renderPendingPaymentBanner(pending);
      if (pending && Array.isArray(pending.keys) && pending.keys.length > 0) {
        const seenKeys = readSeenPaymentKeys();
        const seenSet = new Set(seenKeys);
        const newKeys = pending.keys.filter((k) => !seenSet.has(k));
        if (newKeys.length > 0) {
          saveSeenPaymentKeys([...seenKeys, ...newKeys]);
          try {
            localStorage.removeItem(DISMISSED_PAYMENT_KEY);
          } catch {
            // Ignore storage errors.
          }
          renderPendingPaymentBanner(pending);
          const items = Array.isArray(pending.items) ? pending.items : [];
          const newItems = items.filter((it) => newKeys.includes(it.key));
          let payMsg;
          if (newKeys.length === 1 && newItems[0]) {
            const it = newItems[0];
            payMsg = `New ${formatPaymentKindLabel(it.kind)}: ${formatInr(it.amount_inr)} (${it.code})`;
          } else {
            const sum = newItems.reduce((acc, it) => acc + Number(it.amount_inr || 0), 0);
            payMsg =
              sum > 0
                ? `${newKeys.length} new payment requests awaiting verification (${formatInr(sum)})`
                : `${newKeys.length} new payment request${newKeys.length === 1 ? '' : 's'} awaiting verification`;
          }
          toast(payMsg, 'info', 10000);
          playPaymentRequestChime();
          if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            try {
              new Notification('New Payment Request — SarathiDesk', {
                body: payMsg,
                tag: `sd-payment-${pending.latest_key || newKeys[0]}`,
              });
            } catch {
              // Ignore browser Notification failures.
            }
          }
          if (wasBaseline) refreshAll();
        }
      }

      const eventId = data.latest_switched_event_id ? String(data.latest_switched_event_id) : '';
      const switched = Array.isArray(data.latest_switched_items) ? data.latest_switched_items : [];
      if (eventId && switched.length > 0) {
        let seenId = '';
        try {
          seenId = localStorage.getItem(SEEN_PAUSE_EVENT_KEY) || '';
        } catch {
          seenId = '';
        }
        if (seenId !== eventId) {
          try {
            localStorage.setItem(SEEN_PAUSE_EVENT_KEY, eventId);
            localStorage.removeItem(DISMISSED_PAUSE_EVENT_KEY);
          } catch {
            // Ignore storage errors.
          }
          renderUpstreamManualBanner(data);
          const names = switched.slice(0, 3).map((s) => s.name || s.slug).join(', ');
          const suffix = switched.length > 3 ? ` +${switched.length - 3} more` : '';
          const msg = `${switched.length} service${switched.length === 1 ? '' : 's'} paused by provider — switched to Manual Desk: ${names}${suffix}`;
          toast(msg, 'warn', 10000);
          playProviderPauseChime();
          if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            try {
              new Notification('Provider Paused Service — Manual Mode', {
                body: msg,
                tag: `sd-upstream-pause-${eventId}`,
              });
            } catch {
              // Ignore browser Notification failures.
            }
          }
        }
      }
    } catch {
      // Quietly ignore transient polling blips.
    }
  }

  function startAlertsPolling() {
    if (alertsPollTimer) clearInterval(alertsPollTimer);
    hasBaselineAlertCheck = false;
    checkProviderAlerts();
    alertsPollTimer = setInterval(() => {
      if (state.user && !document.hidden) checkProviderAlerts();
    }, 15000);
  }

  function showApp() {
    $('adminBoot').hidden = true;
    $('adminLoginSection').hidden = true;
    $('adminAppSection').hidden = false;
    $('adminLogoutBtn').hidden = false;
    syncSoundToggleUi();
    syncPushUi();
    applyAdminTabFromUrl(window.location.href);
    startAlertsPolling();
    if (window.SDMotion) window.SDMotion.refreshReveals();
  }

  function bindTabs() {
    const tabs = [
      ['admTabQueue', 'admPanelQueue', 'queue'],
      ['admTabManual', 'admPanelManual', 'manual'],
      ['admTabTopups', 'admPanelTopups', 'topups'],
      ['admTabOrders', 'admPanelOrders', 'orders'],
      ['admTabResets', 'admPanelResets', 'resets'],
      ['admTabSettings', 'admPanelSettings', 'settings'],
      ['admTabCatalog', 'admPanelCatalog', 'catalog'],
      ['admTabSvcLogs', 'admPanelSvcLogs', 'svclogs'],
      ['admTabUsers', 'admPanelUsers', 'users'],
      ['admTabAudit', 'admPanelAudit', 'audit'],
    ];
    tabs.forEach(([tid, pid, key]) => {
      $(tid).addEventListener('click', () => {
        tabs.forEach(([t2, p2, k2]) => {
          const active = k2 === key;
          $(t2).setAttribute('aria-selected', String(active));
          $(p2).hidden = !active;
        });
        if (key === 'manual') loadManualQueue();
        if (key === 'catalog') loadAdminCatalog();
        if (key === 'svclogs') loadAdminServiceLogs();
        if (key === 'users') loadUsers();
        if (key === 'audit') {
          loadTelegramStatus();
          loadAuditLogs();
        }
      });
    });
  }

  function renderLlModeControls(cfg) {
    if (!cfg) return;
    const badge = $('admLlModeBadge');
    const autoBtn = $('admLlAutoBtn');
    const manualBtn = $('admLlManualBtn');
    const toggleBtn = $('admLlToggleBtn');
    if (!badge || !autoBtn || !manualBtn || !toggleBtn) return;

    const enabled = cfg.ll_exam_enabled !== false;
    const isManual = cfg.ll_exam_fulfillment_mode === 'manual';
    state.llExamCfg = cfg;

    if (!enabled) {
      badge.className = 'badge badge-danger';
      badge.textContent = cfg.ll_exam_admin_disabled ? 'PAUSED (OFF)' : 'OFFLINE UPSTREAM';
      toggleBtn.className = 'btn btn-primary btn-sm';
      toggleBtn.textContent = 'Enable Service';
    } else if (isManual) {
      badge.className = 'badge badge-warn';
      badge.textContent = 'MANUAL DESK';
      toggleBtn.className = 'btn btn-danger btn-sm';
      toggleBtn.textContent = 'Pause / Turn Off';
    } else {
      badge.className = 'badge badge-success';
      badge.textContent = 'AUTO (API)';
      toggleBtn.className = 'btn btn-danger btn-sm';
      toggleBtn.textContent = 'Pause / Turn Off';
    }

    autoBtn.className = !isManual && enabled ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm';
    manualBtn.className = isManual && enabled ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm';
  }

  async function updateLlExamService(patch, successMsg) {
    const btns = [$('admLlAutoBtn'), $('admLlManualBtn'), $('admLlToggleBtn')].filter(Boolean);
    btns.forEach((b) => { b.disabled = true; });
    try {
      const res = await request('/api/admin/services/ll-exam-pass', { method: 'PATCH', body: patch });
      if (res.data?.warning) toast(res.data.warning, 'warn', 6000);
      else toast(successMsg, 'success', 4000);
      await refreshAll();
    } catch (err) {
      toast(err.message || 'Could not update LL Exam mode.', 'danger');
    } finally {
      btns.forEach((b) => { b.disabled = false; });
    }
  }

  const LL_COMPLETE_PRESETS = Object.freeze([
    { value: 'passed', label: 'Passed', tone: 'success', message: 'Passed — LL Exam completed manually. Please check your Sarathi portal for status.' },
    { value: 'wrong_app_dob', label: 'Wrong App No or DOB', tone: 'danger', message: 'Application Number or Date of Birth did not match Sarathi records.' },
    { value: 'wrong_password', label: 'Wrong Password', tone: 'danger', message: 'Submitted LL test SMS password was incorrect or expired.' },
    { value: 'not_scheduled', label: 'Not Scheduled', tone: 'warn', message: 'LL Exam slot is not scheduled or not active yet on Sarathi Parivahan.' },
    { value: 'photo_mismatch', label: 'Face / Photo Mismatch', tone: 'warn', message: 'Live face verification / photo check failed. Please submit a clearer photo.' },
    { value: 'custom', label: 'Other (Custom Remark)', tone: 'info', message: '' },
  ]);

  const LL_REJECT_PRESETS = Object.freeze([
    { value: 'wrong_app_dob', label: 'Wrong App No or DOB', tone: 'danger', message: 'Wrong Application Number or Date of Birth submitted. Amount refunded to wallet.' },
    { value: 'wrong_password', label: 'Wrong Password', tone: 'danger', message: 'Wrong LL test password from SMS. Please verify and resubmit.' },
    { value: 'not_scheduled', label: 'Not Scheduled', tone: 'warn', message: 'LL Exam is not scheduled / test link not active yet.' },
    { value: 'photo_mismatch', label: 'Face / Photo Mismatch', tone: 'warn', message: 'Face check failed — applicant photo did not match.' },
    { value: 'absent', label: 'Applicant Absent / Incomplete', tone: 'warn', message: 'Applicant did not complete the required verification steps.' },
    { value: 'custom', label: 'Other (Custom Remark)', tone: 'danger', message: '' },
  ]);

  function drawRoundedRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function wrapCanvasText(ctx, text, maxWidth, maxLines = 4) {
    const words = String(text || '').trim().split(/\s+/).filter(Boolean);
    if (!words.length) return ['—'];
    const lines = [];
    let current = words[0];
    for (let i = 1; i < words.length; i += 1) {
      const candidate = `${current} ${words[i]}`;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        lines.push(current);
        current = words[i];
        if (lines.length === maxLines - 1) break;
      }
    }
    const usedCount = lines.reduce((sum, l) => sum + l.split(/\s+/).length, 0);
    if (usedCount < words.length) {
      const rest = words.slice(usedCount).join(' ');
      lines.push(ctx.measureText(rest).width > maxWidth ? `${rest.slice(0, 72)}…` : rest);
    }
    return lines.slice(0, maxLines);
  }

  /**
   * Generates a crisp 1600×900 SarathiDesk-branded portal order status card PNG.
   * Deliberately distinct from official government/Parivahan screenshots (no fake scores or licence-generated claims).
   */
  function generateStatusCardDataUri({ presetLabel, tone, orderCode, applicantName, applicationId, remark }) {
    const W = 1600;
    const H = 900;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    const PALETTES = {
      success: { bg: '#ecfdf5', border: '#6ee7b7', text: '#047857', accent: '#10b981' },
      danger: { bg: '#fef2f2', border: '#fca5a5', text: '#b91c1c', accent: '#dc2626' },
      warn: { bg: '#fffbeb', border: '#fcd34d', text: '#b45309', accent: '#d97706' },
      info: { bg: '#eff6ff', border: '#93c5fd', text: '#1d4ed8', accent: '#1372da' },
    };
    const pal = PALETTES[tone] || PALETTES.info;

    // Glacier-blue soft background
    const bgGrad = ctx.createLinearGradient(0, 0, W, H);
    bgGrad.addColorStop(0, '#eef5fc');
    bgGrad.addColorStop(1, '#dceafa');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    // Main frosted card
    ctx.save();
    ctx.shadowColor = 'rgba(13, 62, 124, 0.14)';
    ctx.shadowBlur = 40;
    ctx.shadowOffsetY = 18;
    drawRoundedRect(ctx, 72, 60, W - 144, H - 120, 32);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.restore();
    drawRoundedRect(ctx, 72, 60, W - 144, H - 120, 32);
    ctx.strokeStyle = 'rgba(19, 114, 218, 0.18)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Top accent bar (clipped cleanly to card rounded corners)
    ctx.save();
    drawRoundedRect(ctx, 72, 60, W - 144, H - 120, 32);
    ctx.clip();
    ctx.fillStyle = pal.accent;
    ctx.fillRect(72, 60, W - 144, 14);
    ctx.restore();

    // Header row: SarathiDesk brand mark + right pill
    ctx.fillStyle = '#1372da';
    drawRoundedRect(ctx, 126, 116, 52, 52, 14);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 26px Ubuntu, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('SD', 152, 143);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#0f2544';
    ctx.font = 'bold 34px Ubuntu, system-ui, sans-serif';
    ctx.fillText('SarathiDesk', 196, 140);
    ctx.fillStyle = '#476582';
    ctx.font = '500 20px Ubuntu, system-ui, sans-serif';
    ctx.fillText('LL Exam Order Status Update', 196, 168);

    // Header right status tag
    const pillLabel = String(presetLabel || 'STATUS UPDATE').toUpperCase();
    ctx.font = 'bold 22px Ubuntu, system-ui, sans-serif';
    const pillW = Math.min(540, Math.max(220, ctx.measureText(pillLabel).width + 64));
    const pillX = W - 126 - pillW;
    drawRoundedRect(ctx, pillX, 114, pillW, 56, 28);
    ctx.fillStyle = pal.bg;
    ctx.fill();
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.fillStyle = pal.text;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(pillLabel, pillX + pillW / 2, 143);

    // Divider
    ctx.beginPath();
    ctx.moveTo(126, 206);
    ctx.lineTo(W - 126, 206);
    ctx.strokeStyle = 'rgba(15, 37, 68, 0.1)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Detail grid (Order Code, Applicant Name, Application Number)
    const drawDetailBox = (x, y, w, label, value, mono = false) => {
      drawRoundedRect(ctx, x, y, w, 134, 18);
      ctx.fillStyle = '#f6faff';
      ctx.fill();
      ctx.strokeStyle = 'rgba(19, 114, 218, 0.14)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = '#536f8c';
      ctx.font = '600 18px Ubuntu, system-ui, sans-serif';
      ctx.fillText(label.toUpperCase(), x + 26, y + 40);

      ctx.fillStyle = '#0f2544';
      ctx.font = mono
        ? 'bold 34px "JetBrains Mono", Consolas, monospace'
        : 'bold 34px Ubuntu, system-ui, sans-serif';
      const display = String(value || '—').trim().slice(0, 34) || '—';
      ctx.fillText(display, x + 26, y + 96);
    };

    const innerW = W - 252;
    const colGap = 28;
    const halfW = (innerW - colGap) / 2;
    drawDetailBox(126, 240, halfW, 'Applicant Name', applicantName || '—', false);
    drawDetailBox(126 + halfW + colGap, 240, halfW, 'Application Number', applicationId || '—', true);

    // Remark Panel
    drawRoundedRect(ctx, 126, 408, innerW, 290, 22);
    ctx.fillStyle = pal.bg;
    ctx.fill();
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 2.5;
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = pal.text;
    ctx.font = 'bold 20px Ubuntu, system-ui, sans-serif';
    ctx.fillText('REMARK / STATUS NOTE', 162, 462);

    ctx.fillStyle = '#0f2544';
    ctx.font = '500 32px Ubuntu, system-ui, sans-serif';
    const lines = wrapCanvasText(ctx, remark || presetLabel, innerW - 72, 4);
    lines.forEach((line, idx) => {
      ctx.fillText(line, 162, 524 + idx * 44);
    });

    // Footer metadata + transparent disclaimer
    const istStr = formatIst(new Date().toISOString());
    ctx.fillStyle = '#476582';
    ctx.font = '600 19px "JetBrains Mono", Consolas, monospace';
    ctx.textAlign = 'left';
    ctx.fillText(`Order: ${orderCode}   •   Updated: ${istStr}`, 126, 756);

    ctx.fillStyle = '#64748b';
    ctx.font = '500 17px Ubuntu, system-ui, sans-serif';
    ctx.fillText(
      'SarathiDesk Portal Status Summary — Internal remark card only. Not a government-issued certificate or official Parivahan screenshot.',
      126,
      798
    );

    return canvas.toDataURL('image/png');
  }

  function buildLlStatusCardControls({ order, presets, defaultPreset, remarkInput }) {
    const presetSelect = el(
      'select',
      { class: 'select', 'aria-label': 'Status or common issue preset' },
      ...presets.map((p) => el('option', { value: p.value, text: p.label }))
    );
    presetSelect.value = defaultPreset;

    const nameInput = el('input', {
      type: 'text',
      class: 'input',
      maxlength: '60',
      placeholder: 'Enter applicant name',
      value: order.user_name || '',
      'aria-label': 'Applicant name for status card',
    });
    const appNoInput = el('input', {
      type: 'text',
      class: 'input mono',
      maxlength: '20',
      placeholder: 'Application number',
      value: order.application_id || '',
      'aria-label': 'Application number for status card',
    });

    const getPreset = () => presets.find((p) => p.value === presetSelect.value) || presets[0];

    presetSelect.addEventListener('change', () => {
      const p = getPreset();
      if (p.message) remarkInput.value = p.message;
    });

    return {
      presetSelect,
      nameInput,
      appNoInput,
      getPreset,
      fieldsGrid: el(
        'div',
        { class: 'stack', style: 'gap:10px;' },
        el('div', { class: 'field' }, el('label', { class: 'field-label', text: 'Status / Common Issue Preset' }), presetSelect),
        el(
          'div',
          { class: 'form-grid form-grid-2', style: 'gap:10px;' },
          el('div', { class: 'field' }, el('label', { class: 'field-label', text: 'Applicant Name (editable)' }), nameInput),
          el('div', { class: 'field' }, el('label', { class: 'field-label', text: 'Application Number (editable)' }), appNoInput)
        )
      ),
    };
  }

  function openManualCompleteLlModal(order) {
    const msgInput = el('textarea', {
      class: 'textarea',
      maxlength: '500',
      placeholder: 'Select a preset above or enter a custom remark…',
      text: LL_COMPLETE_PRESETS[0].message,
    });
    const cardCtrl = buildLlStatusCardControls({
      order,
      presets: LL_COMPLETE_PRESETS,
      defaultPreset: 'passed',
      remarkInput: msgInput,
    });
    const fileInput = el('input', {
      type: 'file',
      accept: 'image/jpeg,image/png',
      'aria-label': 'Upload real screenshot (JPG or PNG)',
    });
    const preview = el('img', { class: 'proof-img', style: 'max-height:220px;object-fit:contain;', hidden: true, alt: 'Attachment preview' });
    const fileMeta = el('span', { class: 'field-hint', text: 'Upload an actual exam screenshot (JPG/PNG, max 5 MB) or generate a SarathiDesk status card PNG below.' });
    const downloadCardLink = el('a', { class: 'btn btn-secondary btn-sm', download: `${order.order_code}-status-card.png`, text: 'Download PNG', hidden: true });
    const errBanner = el('div', { class: 'banner banner-danger', role: 'alert', hidden: true });
    let screenshotUri = null;

    const genBtn = el('button', {
      type: 'button',
      class: 'btn btn-secondary btn-sm',
      text: 'Generate SarathiDesk Status Card',
      onClick: () => {
        errBanner.hidden = true;
        const p = cardCtrl.getPreset();
        const dataUri = generateStatusCardDataUri({
          presetLabel: p.value === 'custom' ? 'STATUS UPDATE' : p.label,
          tone: p.tone,
          orderCode: order.order_code,
          applicantName: cardCtrl.nameInput.value.trim(),
          applicationId: cardCtrl.appNoInput.value.trim() || order.application_id,
          remark: msgInput.value.trim() || p.message || p.label,
        });
        screenshotUri = dataUri;
        fileInput.value = '';
        preview.src = dataUri;
        preview.hidden = false;
        downloadCardLink.href = dataUri;
        downloadCardLink.hidden = false;
        fileMeta.textContent = `Ready: 1600×900 SarathiDesk status card PNG (${Math.round((dataUri.length * 0.75) / 1024)} KB).`;
      },
    });

    fileInput.addEventListener('change', (e) => {
      errBanner.hidden = true;
      const f = e.target.files?.[0];
      if (!f) {
        screenshotUri = null;
        preview.hidden = true;
        downloadCardLink.hidden = true;
        return;
      }
      if (!['image/jpeg', 'image/png'].includes(f.type) && !/\.(jpe?g|png)$/i.test(f.name)) {
        errBanner.textContent = 'Only JPG or PNG screenshot images are allowed.';
        errBanner.hidden = false;
        e.target.value = '';
        return;
      }
      if (f.size < 2048 || f.size > 5 * 1024 * 1024) {
        errBanner.textContent = 'Screenshot must be between 2 KB and 5 MB.';
        errBanner.hidden = false;
        e.target.value = '';
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        screenshotUri = String(reader.result);
        preview.src = screenshotUri;
        preview.hidden = false;
        downloadCardLink.hidden = true;
        fileMeta.textContent = `Ready: ${f.name} (${Math.max(1, Math.round(f.size / 1024))} KB)`;
      };
      reader.onerror = () => {
        errBanner.textContent = 'Could not read selected image.';
        errBanner.hidden = false;
      };
      reader.readAsDataURL(f);
    });

    const submitBtn = el('button', { type: 'submit', class: 'btn btn-download-success', text: 'Mark Completed' });
    const form = el(
      'form',
      {
        class: 'stack',
        onSubmit: async (e) => {
          e.preventDefault();
          errBanner.hidden = true;
          submitBtn.disabled = true;
          try {
            await request(`/api/admin/orders/${order.id}/manual-complete`, {
              method: 'POST',
              body: {
                message: msgInput.value.trim() || 'Completed manually by admin.',
                screenshot: screenshotUri || undefined,
              },
            });
            closeModal();
            toast(`LL order ${order.order_code} marked COMPLETED.`, 'success');
            await refreshAll();
          } catch (err) {
            errBanner.textContent = err.message || 'Could not complete order.';
            errBanner.hidden = false;
            submitBtn.disabled = false;
          }
        },
      },
      errBanner,
      el('div', { class: 'banner banner-info', text: `${order.order_code} · App ${order.application_id} · ${order.state}` }),
      cardCtrl.fieldsGrid,
      el('div', { class: 'field' }, el('label', { class: 'field-label', text: 'Completion Message / Remark' }), msgInput),
      el(
        'div',
        { class: 'field' },
        el('label', { class: 'field-label', text: 'Real Screenshot Upload or SarathiDesk Status Card (JPG / PNG)' }),
        el('div', { class: 'row', style: 'gap:8px;flex-wrap:wrap;align-items:center;' }, genBtn, downloadCardLink),
        fileInput,
        fileMeta,
        preview
      ),
      el(
        'div',
        { class: 'row', style: 'justify-content:flex-end;gap:8px;' },
        el('button', { type: 'button', class: 'btn btn-secondary', text: 'Cancel', onClick: () => closeModal() }),
        submitBtn
      )
    );
    openModal({
      title: `Complete & Upload Screenshot — ${order.order_code}`,
      subtitle: `${order.user_name || 'Customer'}${order.user_phone ? ` · ${order.user_phone}` : ''}`,
      bodyNodes: [form],
    });
  }

  function openManualRejectLlModal(order) {
    const reasonInput = el('textarea', {
      class: 'textarea',
      maxlength: '300',
      placeholder: 'Select a common issue above or enter a custom rejection reason…',
      text: LL_REJECT_PRESETS[0].message,
    });
    const cardCtrl = buildLlStatusCardControls({
      order,
      presets: LL_REJECT_PRESETS,
      defaultPreset: 'wrong_app_dob',
      remarkInput: reasonInput,
    });
    const fileInput = el('input', {
      type: 'file',
      accept: 'image/jpeg,image/png',
      'aria-label': 'Upload optional issue screenshot (JPG or PNG)',
    });
    const preview = el('img', { class: 'proof-img', style: 'max-height:200px;object-fit:contain;', hidden: true, alt: 'Status card preview' });
    const fileMeta = el('span', { class: 'field-hint', text: 'Optional: generate a branded SarathiDesk remark card PNG or upload a JPG/PNG screenshot.' });
    const downloadCardLink = el('a', { class: 'btn btn-secondary btn-sm', download: `${order.order_code}-issue-card.png`, text: 'Download PNG', hidden: true });
    const errBanner = el('div', { class: 'banner banner-danger', role: 'alert', hidden: true });
    let screenshotUri = null;

    const genBtn = el('button', {
      type: 'button',
      class: 'btn btn-secondary btn-sm',
      text: 'Generate SarathiDesk Status Card',
      onClick: () => {
        errBanner.hidden = true;
        const p = cardCtrl.getPreset();
        const dataUri = generateStatusCardDataUri({
          presetLabel: p.value === 'custom' ? 'REJECTED' : p.label,
          tone: p.tone,
          orderCode: order.order_code,
          applicantName: cardCtrl.nameInput.value.trim(),
          applicationId: cardCtrl.appNoInput.value.trim() || order.application_id,
          remark: reasonInput.value.trim() || p.message || p.label,
        });
        screenshotUri = dataUri;
        fileInput.value = '';
        preview.src = dataUri;
        preview.hidden = false;
        downloadCardLink.href = dataUri;
        downloadCardLink.hidden = false;
        fileMeta.textContent = `Ready: 1600×900 SarathiDesk remark card PNG (${Math.round((dataUri.length * 0.75) / 1024)} KB).`;
      },
    });

    fileInput.addEventListener('change', (e) => {
      errBanner.hidden = true;
      const f = e.target.files?.[0];
      if (!f) {
        screenshotUri = null;
        preview.hidden = true;
        downloadCardLink.hidden = true;
        return;
      }
      if (!['image/jpeg', 'image/png'].includes(f.type) && !/\.(jpe?g|png)$/i.test(f.name)) {
        errBanner.textContent = 'Only JPG or PNG screenshot images are allowed.';
        errBanner.hidden = false;
        e.target.value = '';
        return;
      }
      if (f.size < 2048 || f.size > 5 * 1024 * 1024) {
        errBanner.textContent = 'Screenshot must be between 2 KB and 5 MB.';
        errBanner.hidden = false;
        e.target.value = '';
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        screenshotUri = String(reader.result);
        preview.src = screenshotUri;
        preview.hidden = false;
        downloadCardLink.hidden = true;
        fileMeta.textContent = `Ready: ${f.name} (${Math.max(1, Math.round(f.size / 1024))} KB)`;
      };
      reader.readAsDataURL(f);
    });

    const submitBtn = el('button', {
      type: 'button',
      class: 'btn btn-danger',
      text: order.payment_method === 'wallet' && !order.user_refunded
        ? `Reject & Refund ${formatInr(order.price_charged_inr)}`
        : 'Reject Order',
      onClick: async () => {
        errBanner.hidden = true;
        submitBtn.disabled = true;
        try {
          const res = await request(`/api/admin/orders/${order.id}/manual-reject`, {
            method: 'POST',
            body: {
              reason: reasonInput.value.trim() || 'Rejected manually by admin.',
              screenshot: screenshotUri || undefined,
            },
          });
          closeModal();
          const ref = Number(res.data?.refunded_inr || 0);
          toast(
            ref > 0 ? `Rejected ${order.order_code} and refunded ${formatInr(ref)} to wallet.` : `Rejected ${order.order_code}.`,
            'info',
            5000
          );
          await refreshAll();
        } catch (err) {
          errBanner.textContent = err.message || 'Could not reject order.';
          errBanner.hidden = false;
          submitBtn.disabled = false;
        }
      },
    });
    openModal({
      title: `Reject Order — ${order.order_code}`,
      subtitle: `Application ${order.application_id}`,
      bodyNodes: [
        errBanner,
        cardCtrl.fieldsGrid,
        el('div', { class: 'field' }, el('label', { class: 'field-label', text: 'Rejection Reason / Remark' }), reasonInput),
        el(
          'div',
          { class: 'field' },
          el('label', { class: 'field-label', text: 'Optional Remark Card or Screenshot (JPG / PNG)' }),
          el('div', { class: 'row', style: 'gap:8px;flex-wrap:wrap;align-items:center;' }, genBtn, downloadCardLink),
          fileInput,
          fileMeta,
          preview
        ),
      ],
      footerNodes: [
        el('button', { type: 'button', class: 'btn btn-secondary', text: 'Cancel', onClick: () => closeModal() }),
        submitBtn,
      ],
    });
  }

  async function refreshAll() {
    try {
      const qEnc = encodeURIComponent($('admOrderSearch').value.trim());
      const stEnc = encodeURIComponent($('admOrderStatusFilter').value);
      const [ovRes, ordRes, svcOrdRes, manRes, topRes, rstRes, cfgRes] = await Promise.all([
        request('/api/admin/overview'),
        request(`/api/admin/orders?q=${qEnc}&status=${stEnc}`),
        request(`/api/admin/service-orders?q=${qEnc}&status=${stEnc}`),
        request('/api/admin/manual-queue'),
        request('/api/admin/wallet-topups'),
        request('/api/admin/password-resets'),
        request('/api/config'),
      ]);

      renderOverview(ovRes.data);
      renderLlModeControls(cfgRes.data);
      state.orders = ordRes.data.orders || [];
      state.serviceOrders = svcOrdRes.data.orders || [];
      state.manualQueue = manRes.data.orders || [];
      state.manualLlOrders = manRes.data.ll_orders || [];
      state.topups = topRes.data.topups || [];
      state.resets = rstRes.data.password_resets || [];
      renderQueue();
      renderManualQueue();
      renderTopups();
      renderAllOrders();
      renderResets();
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        showGate();
      } else {
        toast(err.message || 'Failed to load admin data.', 'danger');
      }
    }
  }

  function renderOverview(d) {
    state.mode = d.primeapi.mode;
    if (d.primeapi.topup_url) state.primeapiTopupUrl = d.primeapi.topup_url;
    const isLive = state.mode === 'live';
    $('liveMisconfigBanner').hidden = !d.primeapi.live_misconfigured;

    $('admBalance').textContent = d.primeapi.balance_inr !== null ? formatInr(d.primeapi.balance_inr) : 'Unavailable';
    $('admBalanceSub').textContent = d.primeapi.balance_error
      ? d.primeapi.balance_error
      : isLive
        ? 'PrimeAPI live wallet'
        : 'Local sandbox wallet';
    const topupBtnLabel = isLive ? 'Top Up PrimeAPI ↗' : 'Top Up Sandbox';
    if ($('admHeroTopupBtn')) $('admHeroTopupBtn').textContent = topupBtnLabel;
    if ($('admPrimeTopupBtn')) $('admPrimeTopupBtn').textContent = isLive ? 'Top Up ↗' : 'Top Up +';
    if ($('setPrimeBalance')) {
      $('setPrimeBalance').textContent = d.primeapi.balance_inr !== null ? formatInr(d.primeapi.balance_inr) : 'Unavailable';
    }
    if ($('setPortalBalances')) {
      $('setPortalBalances').textContent = formatInr(d.kpis.total_portal_wallet_inr || 0);
    }

    const lowBanner = $('lowBalanceBanner');
    if (d.primeapi.is_low_balance) {
      lowBanner.textContent = `Low PrimeAPI balance warning: ${formatInr(d.primeapi.balance_inr)} remaining (threshold ${formatInr(d.primeapi.low_balance_warn_inr)}). Top up before approving new orders.`;
      lowBanner.hidden = false;
    } else {
      lowBanner.hidden = true;
    }

    const animate = window.SDMotion && window.SDMotion.animateNumber;
    const setInt = (node, val) => {
      if (!node) return;
      if (animate) animate(node, val, { formatter: (v) => String(Math.round(v)), durationMs: 280 });
      else node.textContent = String(val);
    };
    const setMoney = (node, val) => {
      if (!node) return;
      if (animate) animate(node, val, { formatter: formatInr, durationMs: 320 });
      else node.textContent = formatInr(val);
    };
    setMoney($('admPortalWalletBal'), d.kpis.total_portal_wallet_inr || 0);
    if ($('admPortalWalletSub')) {
      const topupsStr = formatInr(d.kpis.total_topups_verified_inr || 0);
      const spentStr = formatInr(d.kpis.total_debited_inr || 0);
      const refundStr = formatInr(d.kpis.total_refunded_inr || 0);
      $('admPortalWalletSub').textContent = `+${topupsStr} top-ups · −${spentStr} spent · +${refundStr} refunded`;
    }
    setInt(
      $('admPendingPay'),
      d.kpis.pending_payments + d.kpis.pending_reset_payments + (d.kpis.pending_wallet_topups || 0)
    );
    setInt($('admActiveOrders'), d.kpis.active_orders);
    const failCount = Number(d.kpis.failed_submissions || 0);
    $('admFailedSub').textContent = `${failCount} failed ${failCount === 1 ? 'submit' : 'submits'}`;
    setMoney($('admGrossRev'), d.kpis.gross_revenue_inr);
    $('admWholesale').textContent = formatInr(d.kpis.wholesale_cost_inr);
    setMoney($('admNetProfit'), d.kpis.net_profit_inr);
    const compCount = Number(d.kpis.completed_orders || 0);
    $('admCompletedCount').textContent = `${compCount} completed ${compCount === 1 ? 'order' : 'orders'}`;

    $('setLlPrice').value = String(d.settings.ll_exam_price_inr);
    $('setResetPrice').value = String(d.settings.password_reset_price_inr);
    $('setMinTopup').value = String(d.settings.min_wallet_topup_inr ?? 500);
    $('setUpiId').value = d.settings.upi_id;
    $('setUpiName').value = d.settings.upi_payee_name;
    $('setPrimeMode').textContent = isLive ? 'LIVE (primeapi.site)' : 'MOCK (Local Sandbox)';
    $('setKeyStatus').textContent = d.primeapi.key_configured ? 'Configured in .env (redacted)' : 'Not configured';
    if (d.gateway) {
      $('setGatewayMode').textContent =
        d.gateway.mode === 'payflow' ? `PAYFLOW (${d.gateway.payflow_base_url})` : 'BUILTIN (UPI QR + Admin Review)';
      $('setPayflowWebhook').textContent = d.gateway.payflow_webhook_configured
        ? 'HMAC secret set (redacted)'
        : 'Not configured';
    }
  }

  function openRejectModal(title, submitUrl, onDone) {
    const reasonInput = el('textarea', {
      class: 'textarea',
      placeholder: 'Explain why this UTR could not be verified…',
    });
    const submitBtn = el('button', {
      type: 'button',
      class: 'btn btn-danger',
      text: 'Reject Payment',
      onClick: async () => {
        submitBtn.disabled = true;
        try {
          await request(submitUrl, { method: 'POST', body: { reason: reasonInput.value.trim() } });
          closeModal();
          toast('Payment rejected.', 'info');
          onDone();
        } catch (err) {
          toast(err.message, 'danger');
        } finally {
          submitBtn.disabled = false;
        }
      },
    });
    openModal({
      title,
      bodyNodes: [el('div', { class: 'field' }, el('label', { class: 'field-label', text: 'Rejection Reason' }), reasonInput)],
      footerNodes: [el('button', { type: 'button', class: 'btn btn-secondary', text: 'Cancel', onClick: () => closeModal() }), submitBtn],
    });
  }

  function renderQueue() {
    const container = $('admQueueContainer');
    clear(container);
    const items = state.orders.filter(
      (o) => o.order_status === 'PAYMENT_SUBMITTED' || o.order_status === 'SUBMISSION_FAILED'
    );
    $('admQueueCount').textContent = String(items.length);

    if (!items.length) {
      container.appendChild(
        renderEmptyState({
          iconPaths: ['M22 11.08V12a10 10 0 1 1-5.93-9.14', 'M22 4L12 14.01l-3-3'],
          title: 'Payment queue is clear',
          description: 'No UTR submissions or failed upstream dispatches need your attention right now.',
        })
      );
      return;
    }

    const wrap = el('div', { class: 'table-wrap' });
    const tbl = el('table');
    tbl.appendChild(
      el('thead', {}, el('tr', {}, ['Order', 'Customer', 'Expected / UTR', 'App Details', 'Status', 'Actions'].map((h) => el('th', { text: h }))))
    );
    const tbody = el('tbody');
    for (const o of items) {
      const actions = el('div', { class: 'cell-actions' });
      if (o.has_photo) {
        actions.appendChild(
          el('button', {
            type: 'button',
            class: 'btn btn-ghost btn-sm',
            text: 'Photo',
            onClick: () =>
              openModal({
                title: `Applicant Photo — ${o.order_code}`,
                bodyNodes: [el('img', { class: 'proof-img', src: `/api/admin/orders/${o.id}/photo`, alt: `Photo for ${o.order_code}` })],
                footerNodes: [el('button', { type: 'button', class: 'btn btn-secondary', text: 'Close', onClick: () => closeModal() })],
              }),
          })
        );
      }
      if (o.order_status === 'PAYMENT_SUBMITTED') {
        actions.appendChild(
          el('button', {
            type: 'button',
            class: 'btn btn-primary btn-sm',
            text: 'Approve & Submit',
            onClick: async (e) => {
              const btn = e.currentTarget;
              btn.disabled = true;
              try {
                await request(`/api/admin/orders/${o.id}/approve-payment`, { method: 'POST' });
                toast(`Order ${o.order_code} approved and submitted to PrimeAPI.`, 'success');
                refreshAll();
              } catch (err) {
                toast(err.message, 'danger', 6000);
                refreshAll();
              } finally {
                btn.disabled = false;
              }
            },
          })
        );
        actions.appendChild(
          el('button', {
            type: 'button',
            class: 'btn btn-danger btn-sm',
            text: 'Reject',
            onClick: () =>
              openRejectModal(`Reject Payment — ${o.order_code}`, `/api/admin/orders/${o.id}/reject-payment`, refreshAll),
          })
        );
      } else if (o.order_status === 'SUBMISSION_FAILED') {
        actions.appendChild(
          el('button', {
            type: 'button',
            class: 'btn btn-primary btn-sm',
            text: 'Retry PrimeAPI Submit',
            onClick: async (e) => {
              const btn = e.currentTarget;
              btn.disabled = true;
              try {
                await request(`/api/admin/orders/${o.id}/retry-submit`, { method: 'POST' });
                toast(`Order ${o.order_code} submitted successfully on retry.`, 'success');
                refreshAll();
              } catch (err) {
                toast(err.message, 'danger', 6000);
                refreshAll();
              } finally {
                btn.disabled = false;
              }
            },
          })
        );
      }

      tbody.appendChild(
        el(
          'tr',
          {},
          el('td', {}, el('div', { class: 'cell-stack' }, el('span', { class: 'mono', style: 'font-weight:600;', text: o.order_code }), el('span', { class: 'cell-sub mono ts-cell', text: formatIst(o.payment_submitted_at || o.created_at) }))),
          el('td', {}, el('div', { class: 'cell-stack' }, el('span', { text: o.user_name || '—' }), el('span', { class: 'cell-sub mono', text: o.user_email || '' }), el('span', { class: 'cell-sub mono', text: o.user_phone || '' }))),
          el('td', {}, el('div', { class: 'cell-stack' }, el('span', { class: 'mono', style: 'font-weight:600;', text: formatInr(o.price_charged_inr) }), el('span', { class: 'cell-sub mono', text: o.utr || '—' }))),
          el('td', {}, el('div', { class: 'cell-stack' }, el('span', { class: 'mono', text: o.application_id }), el('span', { class: 'cell-sub', text: o.state }), el('span', { class: 'cell-sub mono ts-cell', text: `DOB ${o.dob}` }), o.primeapi_last_error ? el('span', { class: 'field-error', text: o.primeapi_last_error }) : null)),
          el('td', {}, statusBadge(o.order_status)),
          el('td', {}, actions)
        )
      );
    }
    tbl.appendChild(tbody);
    wrap.appendChild(tbl);
    enableMobileCards(wrap);
    container.appendChild(wrap);
  }

  function openCompleteManualModal(order) {
    const isChallan = order.service_slug === 'traffic-rto-challan';
    const msgInput = el('textarea', {
      class: 'textarea',
      maxlength: '500',
      placeholder: isChallan
        ? 'e.g. Challan cleared and official PDF receipt attached.'
        : 'e.g. Completed manually — PDF/confirmation attached.',
      text: isChallan ? 'Challan cleared and final PDF attached.' : 'Completed manually by admin.',
    });
    const fileInput = el('input', {
      type: 'file',
      accept: isChallan ? 'application/pdf' : 'application/pdf,image/jpeg,image/png',
      'aria-label': isChallan ? 'Upload final challan PDF' : 'Upload result PDF or image',
    });
    const fileMeta = el('span', {
      class: 'field-hint',
      text: isChallan
        ? 'Required: attach the actual challan PDF (max 10 MB, verified %PDF- signature).'
        : 'Optional: attach a PDF, JPG, or PNG result (max 5 MB).',
    });
    const errBanner = el('div', { class: 'banner banner-danger', role: 'alert', hidden: true });
    let fileDataUri = null;
    const clearFileBtn = el('button', {
      type: 'button',
      class: 'btn btn-ghost btn-sm',
      text: 'Remove',
      hidden: true,
      onClick: () => {
        fileDataUri = null;
        fileInput.value = '';
        clearFileBtn.hidden = true;
        fileMeta.textContent = isChallan
          ? 'Required: attach the actual challan PDF (max 10 MB, verified %PDF- signature).'
          : 'Optional: attach a PDF, JPG, or PNG result (max 5 MB).';
      },
    });
    fileInput.addEventListener('change', (e) => {
      errBanner.hidden = true;
      const f = e.target.files?.[0];
      if (!f) {
        fileDataUri = null;
        clearFileBtn.hidden = true;
        fileMeta.textContent = isChallan
          ? 'Required: attach the actual challan PDF (max 10 MB, verified %PDF- signature).'
          : 'Optional: attach a PDF, JPG, or PNG result (max 5 MB).';
        return;
      }
      const allowed = isChallan ? ['application/pdf'] : ['application/pdf', 'image/jpeg', 'image/png'];
      const extOk = isChallan ? /\.pdf$/i.test(f.name) : /\.(pdf|jpe?g|png)$/i.test(f.name);
      if (!allowed.includes(f.type) && !extOk) {
        errBanner.textContent = isChallan
          ? 'Only PDF files are allowed for the final challan document.'
          : 'Only PDF, JPG, or PNG files are allowed.';
        errBanner.hidden = false;
        e.target.value = '';
        return;
      }
      if (f.size < 10) {
        errBanner.textContent = 'Selected file is empty.';
        errBanner.hidden = false;
        e.target.value = '';
        return;
      }
      const maxBytes = isChallan ? 10 * 1024 * 1024 : 5 * 1024 * 1024;
      if (f.size > maxBytes) {
        errBanner.textContent = `File exceeds the ${isChallan ? '10' : '5'} MB upload limit.`;
        errBanner.hidden = false;
        e.target.value = '';
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        fileDataUri = String(reader.result);
        clearFileBtn.hidden = false;
        fileMeta.textContent = `Ready: ${f.name} (${Math.max(1, Math.round(f.size / 1024))} KB)`;
      };
      reader.onerror = () => {
        errBanner.textContent = 'Could not read selected file.';
        errBanner.hidden = false;
        fileDataUri = null;
        e.target.value = '';
      };
      reader.readAsDataURL(f);
    });

    const submitBtn = el('button', {
      type: 'submit',
      class: 'btn btn-primary',
      text: isChallan ? 'Upload Final PDF & Complete' : 'Mark Completed',
    });
    const form = el(
      'form',
      {
        class: 'stack',
        onSubmit: async (e) => {
          e.preventDefault();
          errBanner.hidden = true;
          if (isChallan && !fileDataUri && !order.has_final_pdf) {
            errBanner.textContent = 'Please attach the actual challan PDF before completing this paid order.';
            errBanner.hidden = false;
            return;
          }
          submitBtn.disabled = true;
          try {
            await request(`/api/admin/service-orders/${order.id}/complete`, {
              method: 'POST',
              body: {
                message: msgInput.value.trim() || (isChallan ? 'Challan cleared and final PDF uploaded.' : 'Completed manually by admin.'),
                file: fileDataUri || undefined,
              },
            });
            closeModal();
            toast(
              isChallan
                ? `Final challan PDF uploaded for ${order.order_code}. Customer emailed & download unlocked.`
                : `Completed manual order ${order.order_code}.`,
              'success'
            );
            await loadManualQueue();
          } catch (err) {
            errBanner.textContent = err.message || 'Could not complete order.';
            errBanner.hidden = false;
            submitBtn.disabled = false;
          }
        },
      },
      errBanner,
      el(
        'div',
        { class: 'banner banner-info banner-chips' },
        el(
          'div',
          { class: 'banner-chips-head' },
          el('span', { text: order.service_name }),
          el('span', { class: 'audit-event-pill mono', text: order.order_code }),
          el('span', { class: 'badge badge-info mono', text: `Paid ${formatInr(order.price_charged_inr)}` })
        ),
        order.request_summary ? renderInputChips(order.request_summary) : null
      ),
      isChallan
        ? el('div', { class: 'banner banner-warn', text: 'Step 2 of 2: Customer has already paid. Attach the final official challan PDF so they can download it immediately.' })
        : null,
      el('div', { class: 'field' }, el('label', { class: 'field-label', text: 'Completion Message' }), msgInput),
      el(
        'div',
        { class: 'field' },
        el('label', { class: 'field-label', text: isChallan ? 'Actual Challan PDF *' : 'Result File (PDF / JPG / PNG, optional)' }),
        el('div', { class: 'file-drop' }, el('div', { class: 'stack', style: 'gap:6px;flex:1;min-width:200px;' }, fileInput, fileMeta), clearFileBtn)
      ),
      el(
        'div',
        { class: 'row', style: 'justify-content:flex-end;gap:8px;' },
        el('button', { type: 'button', class: 'btn btn-secondary', text: 'Cancel', onClick: () => closeModal() }),
        submitBtn
      )
    );

    openModal({
      title: isChallan ? `Upload Final Challan PDF — ${order.order_code}` : `Complete & Upload — ${order.order_code}`,
      subtitle: `${order.user_name || 'Customer'}${order.user_phone ? ` · ${order.user_phone}` : ''}`,
      bodyNodes: [form],
    });
  }

  async function openChallanQuoteModal(order) {
    if (!state.states) {
      try {
        const cfgRes = await request('/api/config');
        state.states = Array.isArray(cfgRes.data?.states) ? cfgRes.data.states : [];
      } catch {
        state.states = [];
      }
    }
    const amtInput = el('input', {
      type: 'number',
      class: 'input mono',
      min: '1',
      max: '100000',
      step: '0.01',
      placeholder: 'e.g. 500.00',
      value: order.challan_amount_inr !== null && order.challan_amount_inr !== undefined ? String(order.challan_amount_inr) : '',
      required: true,
    });
    const chargeInput = el('input', {
      type: 'number',
      class: 'input mono',
      min: '0',
      max: '50000',
      step: '0.01',
      placeholder: 'e.g. 100.00',
      value: order.service_charge_inr !== null && order.service_charge_inr !== undefined ? String(order.service_charge_inr) : '0',
    });
    const liveChallanEl = el('strong', { class: 'mono', text: '₹0.00' });
    const liveChargeEl = el('strong', { class: 'mono', text: '₹0.00' });
    const liveTotalEl = el('span', { class: 'mono', text: '₹0.00' });
    const updateLiveTotal = () => {
      const c = Math.max(0, Number(amtInput.value) || 0);
      const s = Math.max(0, Number(chargeInput.value) || 0);
      const t = Math.round((c + s) * 100) / 100;
      liveChallanEl.textContent = formatInr(c);
      liveChargeEl.textContent = formatInr(s);
      liveTotalEl.textContent = formatInr(t);
    };
    amtInput.addEventListener('input', updateLiveTotal);
    chargeInput.addEventListener('input', updateLiveTotal);
    updateLiveTotal();

    const initialStates = Array.isArray(order.challan_states) && order.challan_states.length
      ? order.challan_states
      : order.challan_state
        ? String(order.challan_state).split(',').map((s) => s.trim()).filter(Boolean)
        : [];
    const selectedStates = new Set(initialStates);
    const stateSearch = el('input', {
      type: 'search',
      class: 'input',
      placeholder: 'Search states (e.g. West Bengal, Delhi)…',
      'aria-label': 'Filter states',
      style: 'min-height:36px;padding:6px 10px;font-size:13px;',
    });
    const stateCountEl = el('span', { class: 'mono', style: 'font-weight:700;' });
    const stateSelectedChips = el('div', { class: 'state-chips-inline', style: 'justify-content:flex-start;' });
    const stateClearBtn = el('button', {
      type: 'button',
      class: 'btn btn-ghost btn-sm',
      text: 'Clear all',
      onClick: () => {
        selectedStates.clear();
        for (const [st, obj] of stateOptionMap.entries()) {
          obj.checkbox.checked = false;
          obj.label.classList.remove('is-checked');
        }
        syncStateSummary();
      },
    });
    const stateList = el('div', { class: 'state-multi-list', role: 'group', 'aria-label': 'Select one or more States or Union Territories' });
    const stateOptionMap = new Map();
    const syncStateSummary = () => {
      const chosen = Array.from(selectedStates);
      stateCountEl.textContent = chosen.length
        ? `${chosen.length} state${chosen.length === 1 ? '' : 's'} selected`
        : 'None selected (pick at least 1)';
      stateClearBtn.hidden = chosen.length === 0;
      clear(stateSelectedChips);
      for (const st of chosen) {
        stateSelectedChips.appendChild(el('span', { class: 'state-chip', text: st }));
      }
    };
    for (const st of state.states || []) {
      const checked = selectedStates.has(st);
      const checkbox = el('input', {
        type: 'checkbox',
        value: st,
        checked,
        onChange: () => {
          errBanner.hidden = true;
          if (checkbox.checked) selectedStates.add(st);
          else selectedStates.delete(st);
          label.classList.toggle('is-checked', checkbox.checked);
          syncStateSummary();
        },
      });
      const label = el('label', { class: `state-multi-option${checked ? ' is-checked' : ''}` }, checkbox, el('span', { text: st }));
      stateOptionMap.set(st, { checkbox, label });
      stateList.appendChild(label);
    }
    stateSearch.addEventListener('input', () => {
      const q = stateSearch.value.trim().toLowerCase();
      for (const [st, obj] of stateOptionMap.entries()) {
        obj.label.hidden = Boolean(q && !st.toLowerCase().includes(q));
      }
    });
    syncStateSummary();
    const statePickerBox = el(
      'div',
      { class: 'state-multi-box' },
      stateSearch,
      stateList,
      el('div', { class: 'state-multi-summary' }, stateCountEl, stateClearBtn),
      stateSelectedChips
    );
    const msgInput = el('textarea', {
      class: 'textarea',
      maxlength: '300',
      placeholder: 'Optional note (e.g. pending overspeed challan details)',
    });
    const screenshotInput = el('input', {
      type: 'file',
      accept: 'image/jpeg,image/png',
      'aria-label': 'Upload challan price proof screenshot',
    });
    const screenshotMeta = el('span', { class: 'field-hint', text: 'Shown to customer BEFORE payment so they can verify the challan price (JPG/PNG, 2 KB–5 MB).' });
    const screenshotPreview = el('img', { class: 'challan-preview-img', alt: 'Challan price proof preview', hidden: true, style: 'max-height:200px;' });
    let screenshotDataUri = null;
    screenshotInput.addEventListener('change', (e) => {
      errBanner.hidden = true;
      const f = e.target.files?.[0];
      if (!f) {
        screenshotDataUri = null;
        screenshotPreview.hidden = true;
        return;
      }
      if (!['image/jpeg', 'image/png'].includes(f.type) && !/\.(jpe?g|png)$/i.test(f.name)) {
        errBanner.textContent = 'Price proof screenshot must be JPG or PNG.';
        errBanner.hidden = false;
        e.target.value = '';
        return;
      }
      if (f.size < 2048) {
        errBanner.textContent = 'Screenshot is too small (minimum 2 KB).';
        errBanner.hidden = false;
        e.target.value = '';
        return;
      }
      if (f.size > 5 * 1024 * 1024) {
        errBanner.textContent = 'Screenshot exceeds 5 MB limit.';
        errBanner.hidden = false;
        e.target.value = '';
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        screenshotDataUri = String(reader.result);
        screenshotPreview.src = screenshotDataUri;
        screenshotPreview.hidden = false;
        screenshotMeta.textContent = `Price proof ready: ${f.name} (${Math.max(1, Math.round(f.size / 1024))} KB)`;
      };
      reader.onerror = () => {
        errBanner.textContent = 'Could not read screenshot file.';
        errBanner.hidden = false;
      };
      reader.readAsDataURL(f);
    });

    const errBanner = el('div', { class: 'banner banner-danger', role: 'alert', hidden: true });
    const submitBtn = el('button', { type: 'submit', class: 'btn btn-primary', text: 'Save Price Proof & Send Quote' });
    const form = el(
      'form',
      {
        class: 'stack',
        onSubmit: async (e) => {
          e.preventDefault();
          errBanner.hidden = true;
          const chosenStates = Array.from(selectedStates);
          if (!chosenStates.length) {
            errBanner.textContent = 'Select at least one State or Union Territory.';
            errBanner.hidden = false;
            return;
          }
          submitBtn.disabled = true;
          try {
            await request(`/api/admin/service-orders/${order.id}/challan-quote`, {
              method: 'POST',
              body: {
                amount: Number(amtInput.value),
                service_charge: chargeInput.value === '' ? 0 : Number(chargeInput.value),
                states: chosenStates,
                state: chosenStates.join(', '),
                message: msgInput.value.trim(),
                screenshot: screenshotDataUri || undefined,
              },
            });
            closeModal();
            toast(`Price proof & quote sent for ${order.order_code}. Upload the actual PDF after customer pays.`, 'success', 5500);
            await loadManualQueue();
          } catch (err) {
            errBanner.textContent = err.message || 'Could not save challan quote.';
            errBanner.hidden = false;
            submitBtn.disabled = false;
          }
        },
      },
      errBanner,
      el(
        'div',
        { class: 'banner banner-info banner-chips' },
        el(
          'div',
          { class: 'banner-chips-head' },
          el('span', { class: 'audit-event-pill mono', text: order.order_code }),
          el('span', { class: 'cell-sub', text: 'Step 1 of 2 · Price Proof & Quote' })
        ),
        order.request_summary
          ? renderInputChips(order.request_summary)
          : el('span', { class: 'cell-sub', text: 'Vehicle challan request' })
      ),
      el(
        'div',
        { class: 'form-grid form-grid-2' },
        el('div', { class: 'field' }, el('label', { class: 'field-label', text: 'Challan Amount (₹) *' }), amtInput),
        el('div', { class: 'field' }, el('label', { class: 'field-label', text: 'Service Charge (₹)' }), chargeInput)
      ),
      el(
        'div',
        { class: 'challan-breakdown' },
        el('div', { class: 'challan-breakdown-row' }, el('span', { text: 'Challan Amount' }), liveChallanEl),
        el('div', { class: 'challan-breakdown-row' }, el('span', { text: 'Service Charge' }), liveChargeEl),
        el('div', { class: 'challan-breakdown-divider' }),
        el('div', { class: 'challan-breakdown-row challan-breakdown-total' }, el('span', { text: 'Total Customer Pays' }), liveTotalEl)
      ),
      el('div', { class: 'field' }, el('label', { class: 'field-label', text: 'States / Union Territories * (Select one or more)' }), statePickerBox),
      el('div', { class: 'field' }, el('label', { class: 'field-label', text: 'Note (optional)' }), msgInput),
      el('div', { class: 'field' }, el('label', { class: 'field-label', text: 'Challan Price Proof Screenshot (JPG / PNG)' }), screenshotInput, screenshotMeta, screenshotPreview),
      el('div', { class: 'field-hint', text: 'Do NOT upload the final clearance PDF here. After the customer pays the total from their wallet, use "Upload Final PDF" in the queue.' }),
      el(
        'div',
        { class: 'row', style: 'justify-content:flex-end;gap:8px;' },
        el('button', { type: 'button', class: 'btn btn-secondary', text: 'Cancel', onClick: () => closeModal() }),
        submitBtn
      )
    );
    openModal({
      title: `Set Price Proof & Quote — ${order.order_code}`,
      subtitle: 'Step 1 of 2: Share challan price proof, challan amount & service charge. Upload the actual PDF only after payment.',
      wide: true,
      bodyNodes: [form],
    });
  }

  function openRejectManualModal(order) {
    const isUnpaidChallan = order.service_slug === 'traffic-rto-challan' && !order.paid;
    const price = isUnpaidChallan ? 0 : Number(order.price_charged_inr || 0);
    const reasonInput = el('textarea', {
      class: 'textarea',
      maxlength: '300',
      placeholder: 'Explain why this manual order cannot be fulfilled…',
    });
    const errBanner = el('div', { class: 'banner banner-danger', role: 'alert', hidden: true });
    const submitBtn = el('button', {
      type: 'button',
      class: 'btn btn-danger',
      text: price > 0 ? `Reject & Refund ${formatInr(price)}` : 'Reject Request',
      onClick: async () => {
        errBanner.hidden = true;
        submitBtn.disabled = true;
        try {
          const res = await request(`/api/admin/service-orders/${order.id}/reject`, {
            method: 'POST',
            body: { reason: reasonInput.value.trim() || 'Rejected manually by admin.' },
          });
          closeModal();
          const refunded = Number(res.data?.refunded_inr || 0);
          toast(
            refunded > 0
              ? `Rejected ${order.order_code} and refunded ${formatInr(refunded)} to customer wallet.`
              : `Rejected ${order.order_code}.`,
            'info',
            5000
          );
          await loadManualQueue();
          refreshAll();
        } catch (err) {
          errBanner.textContent = err.message || 'Could not reject order.';
          errBanner.hidden = false;
          submitBtn.disabled = false;
        }
      },
    });
    openModal({
      title: `Reject & Refund — ${order.order_code}`,
      subtitle: `${order.service_name} · ${order.user_name || 'Customer'}`,
      bodyNodes: [
        errBanner,
        el(
          'div',
          {
            class: 'banner banner-warn',
            text: price > 0
              ? `${formatInr(price)} will be refunded automatically back to ${order.user_email || "the customer's"} wallet.`
              : 'This free request will be marked failed with your rejection note.',
          }
        ),
        el('div', { class: 'field' }, el('label', { class: 'field-label', text: 'Rejection Reason' }), reasonInput),
      ],
      footerNodes: [
        el('button', { type: 'button', class: 'btn btn-secondary', text: 'Cancel', onClick: () => closeModal() }),
        submitBtn,
      ],
    });
  }

  function renderManualQueue() {
    const container = $('admManualQueueContainer');
    const countEl = $('admManualQueueCount');
    const totalCount = state.manualLlOrders.length + state.manualQueue.length;
    if (countEl) countEl.textContent = String(totalCount);
    if (!container) return;
    clear(container);

    if (!totalCount) {
      container.appendChild(
        renderEmptyState({
          iconPaths: ['M22 11.08V12a10 10 0 1 1-5.93-9.14', 'M22 4L12 14.01l-3-3'],
          tone: 'approved',
          title: 'No pending requests',
          description: 'All Manual LL Exam, Insurance, PUC, Challan, and Manual Desk requests are cleared.',
        })
      );
      return;
    }

    const wrap = el('div', { class: 'table-wrap' });
    const tbl = el('table');
    tbl.appendChild(
      el(
        'thead',
        {},
        el('tr', {}, ['Time (IST)', 'Order / Customer', 'Service & Summary', 'Paid', 'Uploaded File', 'Actions'].map((h) => el('th', { text: h })))
      )
    );
    const tbody = el('tbody');

    for (const o of state.manualLlOrders) {
      const fileCell = o.has_photo
        ? el(
            'div',
            { class: 'cell-actions' },
            el('button', {
              type: 'button',
              class: 'btn btn-secondary btn-sm',
              text: 'Applicant Photo',
              onClick: () =>
                openModal({
                  title: `Applicant Photo — ${o.order_code}`,
                  subtitle: `App ${o.application_id} · ${o.state}`,
                  bodyNodes: [
                    el('img', {
                      class: 'proof-img',
                      src: `/api/admin/orders/${o.id}/photo`,
                      alt: `Applicant photo for ${o.order_code}`,
                    }),
                  ],
                  footerNodes: [
                    el('a', {
                      class: 'btn btn-primary',
                      href: `/api/admin/orders/${o.id}/photo`,
                      download: `${o.order_code}-photo`,
                      text: 'Download',
                    }),
                    el('button', { type: 'button', class: 'btn btn-secondary', text: 'Close', onClick: () => closeModal() }),
                  ],
                }),
            })
          )
        : el('span', { class: 'cell-sub', text: '—' });

      const actions = el(
        'div',
        { class: 'cell-actions' },
        el('button', {
          type: 'button',
          class: 'btn btn-ghost btn-sm',
          text: 'Pass',
          title: 'Reveal encrypted SMS password (audited)',
          onClick: async () => {
            try {
              const r = await request(`/api/admin/orders/${o.id}/reveal-password`);
              openModal({
                title: `SMS Password — ${o.order_code}`,
                subtitle: 'This view has been recorded in the security audit log.',
                bodyNodes: [el('div', { class: 'qr-match-code', style: 'justify-content:center;', text: r.data.password })],
                footerNodes: [el('button', { type: 'button', class: 'btn btn-secondary', text: 'Close', onClick: () => closeModal() })],
              });
            } catch (err) {
              toast(err.message, 'danger');
            }
          },
        }),
        el('button', {
          type: 'button',
          class: 'btn btn-download-success btn-sm',
          text: 'Complete & Upload',
          onClick: () => openManualCompleteLlModal(o),
        }),
        el('button', {
          type: 'button',
          class: 'btn btn-danger btn-sm',
          text: 'Reject & Refund',
          onClick: () => openManualRejectLlModal(o),
        })
      );

      tbody.appendChild(
        el(
          'tr',
          {},
          el('td', { class: 'mono cell-sub ts-cell', text: formatIst(o.created_at) }),
          el(
            'td',
            {},
            el(
              'div',
              { class: 'cell-stack' },
              el('span', { class: 'mono', style: 'font-weight:600;', text: o.order_code }),
              el('span', { text: o.user_name || '—' }),
              el('span', { class: 'cell-sub mono', text: o.user_email || '' }),
              o.user_phone ? el('span', { class: 'cell-sub mono', text: o.user_phone }) : null
            )
          ),
          el(
            'td',
            {},
            el(
              'div',
              { class: 'cell-stack' },
              el(
                'div',
                { class: 'row', style: 'gap:6px;align-items:center;' },
                el('span', { style: 'font-weight:700;', text: 'LL Exam Pass' }),
                el('span', { class: 'badge badge-warn', text: o.order_status })
              ),
              renderInputChips('', [
                ['Application', o.application_id],
                ['DOB', o.dob],
                ['State', o.state],
                ['Password', o.password_masked],
              ])
            )
          ),
          el('td', {
            class: 'mono',
            style: 'font-weight:600;white-space:nowrap;',
            text: formatInr(o.price_charged_inr),
          }),
          el('td', {}, fileCell),
          el('td', {}, actions)
        )
      );
    }

    for (const o of state.manualQueue) {
      const fileNodes = [];
      if (o.service_slug === 'traffic-rto-challan' && o.has_preview) {
        fileNodes.push(
          el('button', {
            type: 'button',
            class: 'btn btn-secondary btn-sm',
            text: 'View Proof',
            onClick: () =>
              openModal({
                title: `Price Proof — ${o.order_code}`,
                subtitle: o.challan_amount_inr !== null
                  ? `Challan ${formatInr(o.challan_amount_inr)} + Service ${formatInr(o.service_charge_inr || 0)} = Total ${formatInr(o.total_amount_inr ?? o.price_charged_inr)}`
                  : o.service_name,
                bodyNodes: [
                  el('img', {
                    class: 'challan-preview-img',
                    src: `/api/services/orders/${o.id}/challan-preview`,
                    alt: `Price proof for ${o.order_code}`,
                  }),
                ],
                footerNodes: [
                  el('a', {
                    class: 'btn btn-secondary',
                    href: `/api/services/orders/${o.id}/challan-preview`,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                    text: 'Open Full Size',
                  }),
                  el('button', { type: 'button', class: 'btn btn-primary', text: 'Close', onClick: () => closeModal() }),
                ],
              }),
          })
        );
      }
      if (o.has_file) {
        fileNodes.push(
          o.file_mime && o.file_mime.startsWith('image/')
            ? el('button', {
                type: 'button',
                class: 'btn btn-secondary btn-sm',
                text: 'Photo',
                onClick: () =>
                  openModal({
                    title: `Customer Upload — ${o.order_code}`,
                    subtitle: o.service_name,
                    bodyNodes: [el('img', { class: 'proof-img', src: `/api/services/orders/${o.id}/file`, alt: `Uploaded file for ${o.order_code}` })],
                    footerNodes: [
                      el('a', { class: 'btn btn-primary', href: `/api/services/orders/${o.id}/file?download=1`, text: 'Download' }),
                      el('button', { type: 'button', class: 'btn btn-secondary', text: 'Close', onClick: () => closeModal() }),
                    ],
                  }),
              })
            : el('a', { class: 'btn btn-secondary btn-sm', href: `/api/services/orders/${o.id}/file?download=1`, text: 'PDF' })
        );
      }
      const fileCell = fileNodes.length
        ? el('div', { class: 'cell-actions' }, ...fileNodes)
        : el('span', { class: 'cell-sub', text: '—' });

      const actions = el(
        'div',
        { class: 'cell-actions' },
        o.has_kyc
          ? el('button', {
              type: 'button',
              class: 'btn btn-secondary btn-sm',
              text: 'View KYC',
              onClick: async (e) => {
                const btn = e.currentTarget;
                btn.disabled = true;
                try {
                  const res = await request(`/api/admin/service-orders/${o.id}/kyc`);
                  const k = res.data.kyc || {};
                  const kv = el(
                    'div',
                    { class: 'card-subtle kv-list' },
                    el('span', { class: 'kv-key', text: 'Vehicle No.' }),
                    el('span', { class: 'kv-val mono', text: k.vehicle_number || '—' }),
                    el('span', { class: 'kv-key', text: 'Vehicle / Plan' }),
                    el('span', { class: 'kv-val', text: `${k.vehicle_type || '—'} · ${k.insurance_type || '—'}` }),
                    el('span', { class: 'kv-key', text: 'Vehicle Mobile' }),
                    el('span', { class: 'kv-val mono', text: k.mobile_number || '—' }),
                    el('span', { class: 'kv-key', text: 'PAN Number' }),
                    el('span', { class: 'kv-val mono', text: k.pan_number || '—' }),
                    el('span', { class: 'kv-key', text: 'Aadhaar Number' }),
                    el('span', { class: 'kv-val mono', text: k.aadhaar_number || '—' }),
                    el('span', { class: 'kv-key', text: 'Owner Name' }),
                    el('span', { class: 'kv-val', text: k.owner_name || '—' }),
                    el('span', { class: 'kv-key', text: 'Terms Accepted' }),
                    el('span', { class: 'kv-val', text: k.terms_accepted ? 'Yes (Terms 1–6)' : 'No' }),
                    k.notes ? el('span', { class: 'kv-key', text: 'Notes' }) : null,
                    k.notes ? el('span', { class: 'kv-val', text: k.notes }) : null
                  );
                  const footer = [];
                  if (k.has_file) {
                    footer.push(
                      el('a', {
                        class: 'btn btn-primary',
                        href: `/api/services/orders/${o.id}/file?download=1`,
                        text: k.file_mime === 'application/pdf' ? 'Download RC PDF' : 'Download RC Image',
                      })
                    );
                  }
                  footer.push(el('button', { type: 'button', class: 'btn btn-secondary', text: 'Close', onClick: () => closeModal() }));
                  openModal({
                    title: `KYC Details — ${o.order_code}`,
                    subtitle: 'Decrypted strictly for admin fulfillment — this access is audit-logged.',
                    bodyNodes: [
                      el('div', { class: 'banner banner-warn', text: 'Handle PAN & Aadhaar securely. Never share outside policy verification.' }),
                      kv,
                    ],
                    footerNodes: footer,
                  });
                } catch (err) {
                  toast(err.message || 'Could not reveal KYC details.', 'danger');
                } finally {
                  btn.disabled = false;
                }
              },
            })
          : null,
        el('button', {
          type: 'button',
          class: 'btn btn-primary btn-sm',
          text: o.service_slug === 'traffic-rto-challan'
            ? !o.paid
              ? o.challan_stage === 'AWAITING_PAYMENT'
                ? 'Update Price Proof'
                : 'Set Price Proof & Quote'
              : 'Upload Final PDF'
            : 'Complete & Upload',
          onClick: () =>
            o.service_slug === 'traffic-rto-challan' && !o.paid
              ? openChallanQuoteModal(o)
              : openCompleteManualModal(o),
        }),
        el('button', {
          type: 'button',
          class: 'btn btn-danger btn-sm',
          text: o.service_slug === 'traffic-rto-challan' && !o.paid ? 'Reject' : 'Reject & Refund',
          onClick: () => openRejectManualModal(o),
        })
      );

      tbody.appendChild(
        el(
          'tr',
          {},
          el('td', { class: 'mono cell-sub ts-cell', text: formatIst(o.created_at) }),
          el(
            'td',
            {},
            el(
              'div',
              { class: 'cell-stack' },
              el('span', { class: 'mono', style: 'font-weight:600;', text: o.order_code }),
              el('span', { text: o.user_name || '—' }),
              el('span', { class: 'cell-sub mono', text: o.user_email || '' }),
              o.user_phone ? el('span', { class: 'cell-sub mono', text: o.user_phone }) : null
            )
          ),
          el(
            'td',
            {},
            el(
              'div',
              { class: 'cell-stack' },
              el('span', { style: 'font-weight:700;', text: o.service_name }),
              renderInputChips(o.request_summary),
              o.service_slug === 'traffic-rto-challan'
                ? el('span', {
                    class: 'cell-sub mono',
                    text: !o.paid
                      ? o.challan_stage === 'AWAITING_PAYMENT'
                        ? `STEP 1 SENT · ${o.challan_state || ''} · UNPAID`
                        : 'STEP 1 · AWAITING PRICE PROOF · UNPAID'
                      : `STEP 2 · PAID${o.challan_state ? ` · ${o.challan_state}` : ''} · UPLOAD FINAL PDF`,
                  })
                : null
            )
          ),
          o.service_slug === 'traffic-rto-challan' && o.challan_stage !== 'AWAITING_QUOTE' && o.challan_amount_inr !== null
            ? el(
                'td',
                {},
                el(
                  'div',
                  { class: 'cell-stack' },
                  el('span', { class: 'mono', style: 'font-weight:700;white-space:nowrap;', text: formatInr(o.total_amount_inr ?? o.price_charged_inr) }),
                  el('span', { class: 'cell-sub mono', style: 'white-space:nowrap;', text: `Challan ${formatInr(o.challan_amount_inr)} + Service ${formatInr(o.service_charge_inr || 0)}` })
                )
              )
            : el('td', {
                class: 'mono',
                style: 'font-weight:600;white-space:nowrap;',
                text: o.service_slug === 'traffic-rto-challan' && o.challan_stage === 'AWAITING_QUOTE'
                  ? 'Quote pending'
                  : formatInr(o.price_charged_inr),
              }),
          el('td', {}, fileCell),
          el('td', {}, actions)
        )
      );
    }
    tbl.appendChild(tbody);
    wrap.appendChild(tbl);
    enableMobileCards(wrap);
    container.appendChild(wrap);
  }

  function renderQuickChecks() {
    const container = $('admQuickChecksContainer');
    const badge = $('admQuickChecksCount');
    const list = state.quickChecks || [];
    const pendingCount = list.filter((r) => r.status === 'PENDING').length;
    if (badge) badge.textContent = `${pendingCount} pending`;
    if (!container) return;
    clear(container);

    if (!list.length) {
      container.appendChild(
        el('div', { class: 'cell-sub', style: 'padding:12px 0;', text: 'No pre-login quick-check leads yet.' })
      );
      return;
    }

    const wrap = el('div', { class: 'table-wrap' });
    const tbl = el('table');
    tbl.appendChild(
      el('thead', {}, el('tr', {}, ['Time (IST)', 'Ref / Type', 'Vehicle', 'WhatsApp / Mobile', 'RC File', 'Status', 'Actions'].map((h) => el('th', { text: h }))))
    );
    const tbody = el('tbody');
    for (const q of list) {
      const actions = el('div', { class: 'cell-actions' });
      if (q.whatsapp_url) {
        actions.appendChild(
          el('a', {
            class: 'btn btn-download-success btn-sm',
            href: q.whatsapp_url,
            target: '_blank',
            rel: 'noopener noreferrer',
            text: 'WhatsApp',
          })
        );
      }
      if (q.status === 'PENDING') {
        actions.appendChild(
          el('button', {
            type: 'button',
            class: 'btn btn-secondary btn-sm',
            text: 'Contacted',
            onClick: async () => {
              try {
                await request(`/api/admin/quick-checks/${q.id}`, { method: 'PATCH', body: { status: 'CONTACTED' } });
                toast(`Marked ${q.request_code} as contacted.`, 'success');
                await loadManualQueue();
              } catch (err) {
                toast(err.message || 'Update failed.', 'danger');
              }
            },
          })
        );
      }
      if (q.status !== 'CLOSED') {
        actions.appendChild(
          el('button', {
            type: 'button',
            class: 'btn btn-ghost btn-sm',
            text: 'Close',
            onClick: async () => {
              try {
                await request(`/api/admin/quick-checks/${q.id}`, { method: 'PATCH', body: { status: 'CLOSED' } });
                toast(`Closed ${q.request_code}.`, 'info');
                await loadManualQueue();
              } catch (err) {
                toast(err.message || 'Update failed.', 'danger');
              }
            },
          })
        );
      }

      tbody.appendChild(
        el(
          'tr',
          {},
          el('td', { class: 'mono cell-sub ts-cell', text: formatIst(q.created_at) }),
          el(
            'td',
            {},
            el(
              'div',
              { class: 'cell-stack' },
              el('span', { class: 'mono', style: 'font-weight:600;', text: q.request_code }),
              el('span', { class: 'cell-sub', text: q.kind === 'challan' ? 'Challan Check' : 'Insurance Check' })
            )
          ),
          el('td', {}, el('span', { class: 'mono', style: 'font-weight:600;', text: q.vehicle_number })),
          el('td', {}, el('span', { class: 'mono tabular', text: q.phone })),
          el(
            'td',
            {},
            q.has_rc
              ? el('a', {
                  class: 'btn btn-secondary btn-sm',
                  href: `/api/admin/quick-checks/${q.id}/rc`,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  text: q.rc_mime === 'application/pdf' ? 'View PDF' : 'View RC',
                })
              : el('span', { class: 'cell-sub', text: '—' })
          ),
          el(
            'td',
            {},
            el('span', {
              class:
                q.status === 'CONTACTED'
                  ? 'badge badge-info'
                  : q.status === 'CLOSED'
                    ? 'badge badge-success'
                    : 'badge badge-warn',
              text: q.status === 'CONTACTED' ? 'Contacted' : q.status === 'CLOSED' ? 'Closed' : 'Pending',
            })
          ),
          el('td', {}, actions)
        )
      );
    }
    tbl.appendChild(tbody);
    wrap.appendChild(tbl);
    enableMobileCards(wrap);
    container.appendChild(wrap);
  }

  async function loadManualQueue() {
    try {
      const [res, qcRes] = await Promise.all([
        request('/api/admin/manual-queue'),
        request('/api/admin/quick-checks').catch(() => ({ data: { requests: [] } })),
      ]);
      state.manualQueue = res.data.orders || [];
      state.manualLlOrders = res.data.ll_orders || [];
      state.quickChecks = qcRes?.data?.requests || [];
      renderManualQueue();
      renderQuickChecks();
      const pendingQc = state.quickChecks.filter((r) => r.status === 'PENDING').length;
      const countEl = $('admManualQueueCount');
      if (countEl) countEl.textContent = String(state.manualLlOrders.length + state.manualQueue.length + pendingQc);
    } catch (err) {
      toast(err.message || 'Could not load manual queue.', 'danger');
    }
  }

  function renderTopups() {
    const container = $('admTopupsContainer');
    clear(container);
    const pendingCount = state.topups.filter((t) => t.payment_status === 'SUBMITTED').length;
    $('admTopupCount').textContent = String(pendingCount);
    if (!state.topups.length) {
      container.appendChild(
        renderEmptyState({
          iconPaths: ['M21 12V7H5a2 2 0 0 1 0-4h14v4', 'M3 5v14a2 2 0 0 0 2 2h16v-5'],
          tone: 'pending',
          title: 'No pending approval',
          description: 'All customer UPI wallet top-ups (min ₹500) have been reviewed.',
        })
      );
      return;
    }

    const wrap = el('div', { class: 'table-wrap' });
    const tbl = el('table');
    tbl.appendChild(
      el('thead', {}, el('tr', {}, ['Top-up Code', 'Customer', 'Amount', 'UTR', 'Status', 'Actions'].map((h) => el('th', { text: h }))))
    );
    const tbody = el('tbody');
    for (const t of state.topups) {
      const actions = el('div', { class: 'cell-actions' });
      if (t.payment_status === 'SUBMITTED') {
        actions.appendChild(
          el('button', {
            type: 'button',
            class: 'btn btn-primary btn-sm',
            text: 'Approve & Credit',
            onClick: async (e) => {
              const btn = e.currentTarget;
              btn.disabled = true;
              try {
                const res = await request(`/api/admin/wallet-topups/${t.id}/approve`, { method: 'POST' });
                toast(`Credited ${formatInr(t.amount_inr)}. New balance: ${formatInr(res.data.new_balance_inr)}.`, 'success');
                refreshAll();
              } catch (err) {
                toast(err.message, 'danger');
                refreshAll();
              } finally {
                btn.disabled = false;
              }
            },
          })
        );
        actions.appendChild(
          el('button', {
            type: 'button',
            class: 'btn btn-danger btn-sm',
            text: 'Reject',
            onClick: () =>
              openRejectModal(`Reject Top-up — ${t.topup_code}`, `/api/admin/wallet-topups/${t.id}/reject`, refreshAll),
          })
        );
      }
      const utrStack = el('div', { class: 'cell-stack' }, el('span', { class: 'mono cell-sub', text: t.utr || '—' }));
      if (t.payment_reject_reason) {
        utrStack.appendChild(el('span', { class: 'cell-sub', style: 'color:var(--danger);', text: t.payment_reject_reason }));
      }
      tbody.appendChild(
        el(
          'tr',
          {},
          el('td', {}, el('div', { class: 'cell-stack' }, el('span', { class: 'mono', style: 'font-weight:600;', text: t.topup_code }), el('span', { class: 'cell-sub mono ts-cell', text: formatIst(t.payment_submitted_at || t.created_at) }))),
          el('td', {}, el('div', { class: 'cell-stack' }, el('span', { text: t.user_name || '—' }), el('span', { class: 'cell-sub mono', text: t.user_email || '' }), el('span', { class: 'cell-sub mono', text: t.user_phone || '' }))),
          el('td', { class: 'mono', style: 'font-weight:600;', text: formatInr(t.amount_inr) }),
          el('td', {}, utrStack),
          el('td', {}, statusBadge(t.payment_status)),
          el('td', {}, actions)
        )
      );
    }
    tbl.appendChild(tbody);
    wrap.appendChild(tbl);
    enableMobileCards(wrap);
    container.appendChild(wrap);
  }

  function openServiceOrderDetailsModal(so) {
    const cleanResp =
      so.response_data && typeof so.response_data === 'object'
        ? Object.fromEntries(
            Object.entries(so.response_data).filter(
              ([k, v]) => !/(base64|pdf_data|photo|image_bytes)/i.test(k) && String(v ?? '').length < 4000
            )
          )
        : null;
    const footer = [];
    if (so.has_file) {
      footer.push(
        el('a', {
          class: 'btn btn-primary',
          href: `/api/services/orders/${so.id}/file?download=1`,
          text: 'Download File',
        })
      );
    }
    footer.push(el('button', { type: 'button', class: 'btn btn-secondary', text: 'Close', onClick: () => closeModal() }));
    openModal({
      title: `${so.service_name} — ${so.order_code}`,
      subtitle: `${formatIst(so.created_at)} · ${so.user_name || '—'} (${so.user_email || ''})`,
      wide: true,
      bodyNodes: [
        el(
          'div',
          { class: 'card-subtle kv-list' },
          el('span', { class: 'kv-key', text: 'Order Code' }),
          el('span', { class: 'kv-val mono', text: so.order_code }),
          el('span', { class: 'kv-key', text: 'Status' }),
          el('span', { class: 'kv-val' }, statusBadge(so.status)),
          el('span', { class: 'kv-key', text: 'Charged / Cost' }),
          el('span', {
            class: 'kv-val mono',
            text: `${formatInr(so.price_charged_inr)} / ${so.wholesale_cost_inr !== null ? formatInr(so.wholesale_cost_inr) : '—'}${so.refunded ? ' (Refunded)' : ''}`,
          }),
          so.primeapi_ref_id && so.primeapi_ref_id !== so.order_code
            ? el('span', { class: 'kv-key', text: 'Reference ID' })
            : null,
          so.primeapi_ref_id && so.primeapi_ref_id !== so.order_code
            ? el('span', { class: 'kv-val mono', text: so.primeapi_ref_id })
            : null,
          so.primeapi_message ? el('span', { class: 'kv-key', text: 'Message' }) : null,
          so.primeapi_message ? el('span', { class: 'kv-val', text: so.primeapi_message }) : null,
          so.request_summary ? el('span', { class: 'kv-key', text: 'Inputs' }) : null,
          so.request_summary ? el('span', { class: 'kv-val' }, renderInputChips(so.request_summary)) : null
        ),
        cleanResp && Object.keys(cleanResp).length
          ? renderServiceResponseDetails(cleanResp, {
              label: 'Response Details',
              includeAdmin: true,
              dedupeMessage: so.primeapi_message || '',
            })
          : null,
      ],
      footerNodes: footer,
    });
  }

  function renderAllOrders() {
    const container = $('admOrdersContainer');
    clear(container);
    const typeFilter = String($('admOrderTypeFilter')?.value || 'all');
    const llList = typeFilter === 'service' ? [] : state.orders.map((o) => ({ _kind: 'll_exam', _ts: o.created_at || '', item: o }));
    const svcList =
      typeFilter === 'll_exam'
        ? []
        : (state.serviceOrders || []).map((so) => ({ _kind: 'service', _ts: so.created_at || '', item: so }));
    const merged = [...llList, ...svcList].sort((a, b) => {
      const ta = a._ts ? Date.parse(a._ts) || 0 : 0;
      const tb = b._ts ? Date.parse(b._ts) || 0 : 0;
      return tb - ta;
    });

    if (!merged.length) {
      const f = String($('admOrderStatusFilter')?.value || '').toUpperCase();
      const q = String($('admOrderSearch')?.value || '').trim();
      const admMap = {
        AWAITING_PAYMENT: { tone: 'pending', title: 'No unpaid orders', description: 'No customer orders are awaiting payment.' },
        PAYMENT_SUBMITTED: { tone: 'pending', title: 'No pending approval', description: 'No order payments are awaiting admin approval.' },
        PAYMENT_REJECTED: { tone: 'rejected', title: 'No rejected payments', description: 'No order payments were rejected.' },
        SUBMISSION_FAILED: { tone: 'rejected', title: 'No failed submissions', description: 'No orders need manual submission retry.' },
        PENDING: { tone: 'pending', title: 'No pending orders', description: 'No orders are waiting in the queue.' },
        PROCESSING: { tone: 'processing', title: 'No processing orders', description: 'No orders are currently processing.' },
        COMPLETED: { tone: 'approved', title: 'No completed orders', description: 'No completed orders match yet.' },
        REJECTED: { tone: 'rejected', title: 'No rejected orders', description: 'No orders have been rejected.' },
        REFUNDED: { tone: 'neutral', title: 'No refunded orders', description: 'No orders have been refunded yet.' },
      };
      const spec = q
        ? { tone: 'neutral', title: 'No matching orders', description: 'Try clearing the search query or filters.' }
        : admMap[f] || { tone: 'neutral', title: 'No orders yet', description: 'Customer LL Exam and service orders will appear here.' };
      container.appendChild(
        renderEmptyState({
          iconPaths: ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z'],
          tone: spec.tone,
          title: spec.title,
          description: spec.description,
        })
      );
      return;
    }

    const wrap = el('div', { class: 'table-wrap' });
    const tbl = el('table');
    tbl.appendChild(
      el('thead', {}, el('tr', {}, ['Order / Service', 'Customer / Details', 'Revenue / Cost', 'Status', 'Actions'].map((h) => el('th', { text: h }))))
    );
    const tbody = el('tbody');
    for (const entry of merged) {
      if (entry._kind === 'service') {
        const so = entry.item;
        const actions = el('div', { class: 'cell-actions' });
        if (so.status === 'PENDING') {
          actions.appendChild(
            el('button', {
              type: 'button',
              class: 'btn btn-primary btn-sm',
              text:
                so.service_slug === 'traffic-rto-challan' && !so.paid
                  ? so.challan_stage === 'AWAITING_PAYMENT'
                    ? 'Update Price Proof'
                    : 'Set Price Proof & Quote'
                  : 'Complete & Upload',
              onClick: () =>
                so.service_slug === 'traffic-rto-challan' && !so.paid
                  ? openChallanQuoteModal(so)
                  : openCompleteManualModal(so),
            })
          );
          actions.appendChild(
            el('button', {
              type: 'button',
              class: 'btn btn-danger btn-sm',
              text: so.service_slug === 'traffic-rto-challan' && !so.paid ? 'Reject' : 'Reject & Refund',
              onClick: () => openRejectManualModal(so),
            })
          );
        }
        if (so.has_file) {
          actions.appendChild(
            el('a', {
              class: 'btn btn-secondary btn-sm',
              href: `/api/services/orders/${so.id}/file?download=1`,
              text: 'Download',
            })
          );
        }
        actions.appendChild(
          el('button', {
            type: 'button',
            class: 'btn btn-ghost btn-sm',
            text: 'Details',
            onClick: () => openServiceOrderDetailsModal(so),
          })
        );

        const profit =
          so.status === 'SUCCESS' && !so.refunded && so.wholesale_cost_inr !== null
            ? Math.round((Number(so.price_charged_inr || 0) - Number(so.wholesale_cost_inr || 0)) * 100) / 100
            : null;
        tbody.appendChild(
          el(
            'tr',
            {},
            el(
              'td',
              {},
              el(
                'div',
                { class: 'cell-stack' },
                el('span', { class: 'mono', style: 'font-weight:600;', text: so.order_code }),
                el('span', { style: 'font-weight:600;font-size:12.5px;', text: so.service_name || so.service_slug }),
                el('span', { class: 'cell-sub mono', text: `${formatIst(so.created_at)} · ${so.primeapi_ref_id || 'Local / Manual'}` })
              )
            ),
            el(
              'td',
              {},
              el(
                'div',
                { class: 'cell-stack' },
                el('span', { text: `${so.user_name || '—'}${so.user_phone ? ` • ${so.user_phone}` : ''}` }),
                so.user_email ? el('span', { class: 'cell-sub mono', text: so.user_email }) : null,
                so.request_summary ? renderInputChips(so.request_summary) : null
              )
            ),
            el(
              'td',
              {},
              el(
                'div',
                { class: 'cell-stack' },
                el('span', { class: 'mono', text: `${formatInr(so.price_charged_inr)} / ${so.wholesale_cost_inr !== null ? formatInr(so.wholesale_cost_inr) : '—'}` }),
                el('span', {
                  class: 'cell-sub mono',
                  text: so.refunded ? 'Refunded' : profit !== null ? `Profit ${formatInr(profit)}` : so.status,
                })
              )
            ),
            el('td', {}, statusBadge(so.status)),
            el('td', {}, actions)
          )
        );
        continue;
      }

      const o = entry.item;
      const actions = el('div', { class: 'cell-actions' });

      actions.appendChild(
        el('button', {
          type: 'button',
          class: 'btn btn-ghost btn-sm',
          text: 'Pass',
          title: 'Reveal encrypted SMS password (audited)',
          onClick: async () => {
            try {
              const r = await request(`/api/admin/orders/${o.id}/reveal-password`);
              openModal({
                title: `SMS Password — ${o.order_code}`,
                subtitle: 'This view has been recorded in the security audit log.',
                bodyNodes: [el('div', { class: 'qr-match-code', style: 'justify-content:center;', text: r.data.password })],
                footerNodes: [el('button', { type: 'button', class: 'btn btn-secondary', text: 'Close', onClick: () => closeModal() })],
              });
            } catch (err) {
              toast(err.message, 'danger');
            }
          },
        })
      );

      if (['PENDING', 'PROCESSING', 'PAYMENT_SUBMITTED', 'SUBMISSION_FAILED'].includes(o.order_status)) {
        actions.appendChild(
          el('button', {
            type: 'button',
            class: 'btn btn-download-success btn-sm',
            text: 'Complete + Screenshot',
            onClick: () => openManualCompleteLlModal(o),
          })
        );
        actions.appendChild(
          el('button', {
            type: 'button',
            class: 'btn btn-danger btn-sm',
            text: 'Reject & Refund',
            onClick: () => openManualRejectLlModal(o),
          })
        );
      }

      if (['PENDING', 'PROCESSING'].includes(o.order_status) && o.primeapi_order_id) {
        actions.appendChild(
          el('button', {
            type: 'button',
            class: 'btn btn-secondary btn-sm',
            text: 'Sync',
            onClick: async () => {
              try {
                await request(`/api/admin/orders/${o.id}/refresh-status`, { method: 'POST' });
                toast('Status synced.', 'success');
                refreshAll();
              } catch (err) {
                toast(err.message, 'danger');
              }
            },
          })
        );
        if (state.mode === 'mock') {
          actions.appendChild(
            el('button', {
              type: 'button',
              class: 'btn btn-primary btn-sm',
              text: 'Sim Complete',
              onClick: async () => {
                try {
                  await request(`/api/admin/orders/${o.id}/simulate-status`, { method: 'POST', body: { status: 'COMPLETED' } });
                  toast('Sandbox order marked COMPLETED with proof PNG.', 'success');
                  refreshAll();
                } catch (err) {
                  toast(err.message, 'danger');
                }
              },
            })
          );
          actions.appendChild(
            el('button', {
              type: 'button',
              class: 'btn btn-danger btn-sm',
              text: 'Sim Reject',
              onClick: async () => {
                try {
                  await request(`/api/admin/orders/${o.id}/simulate-status`, { method: 'POST', body: { status: 'REJECTED' } });
                  toast('Sandbox order rejected & provider wallet auto-refunded.', 'info');
                  refreshAll();
                } catch (err) {
                  toast(err.message, 'danger');
                }
              },
            })
          );
        }
      }

      if (o.order_status === 'COMPLETED' && o.screenshot_available) {
        actions.appendChild(
          el('button', {
            type: 'button',
            class: 'btn btn-secondary btn-sm',
            text: 'Proof',
            onClick: () =>
              openModal({
                title: `Proof — ${o.order_code}`,
                wide: true,
                bodyNodes: [el('img', { class: 'proof-img', src: `/api/orders/${o.id}/screenshot`, alt: 'Order proof' })],
                footerNodes: [
                  el('a', { class: 'btn btn-primary', href: `/api/orders/${o.id}/screenshot?download=1`, text: 'Download' }),
                  el('button', { type: 'button', class: 'btn btn-secondary', text: 'Close', onClick: () => closeModal() }),
                ],
              }),
          })
        );
      }

      if (o.order_status === 'REJECTED' && !o.user_refunded) {
        actions.appendChild(
          el('button', {
            type: 'button',
            class: 'btn btn-secondary btn-sm',
            text: 'Mark Refunded',
            onClick: async () => {
              try {
                const refRes = await request(`/api/admin/orders/${o.id}/mark-refunded`, { method: 'POST' });
                const refAmt = Number(refRes.data?.refunded_inr || 0);
                toast(
                  refAmt > 0 ? `Customer refunded ${formatInr(refAmt)} to wallet.` : 'Customer refund recorded.',
                  'success'
                );
                refreshAll();
              } catch (err) {
                toast(err.message, 'danger');
              }
            },
          })
        );
      }

      tbody.appendChild(
        el(
          'tr',
          {},
          el('td', {}, el('div', { class: 'cell-stack' }, el('span', { class: 'mono', style: 'font-weight:600;', text: o.order_code }), el('span', { style: 'font-weight:600;font-size:12.5px;', text: 'LL Exam Pass' }), el('span', { class: 'cell-sub mono', text: `${formatIst(o.created_at)} · ${o.primeapi_served_by === 'MANUAL' ? 'MANUAL DESK' : (o.primeapi_order_id || 'Not submitted')}` }))),
          el('td', {}, el('div', { class: 'cell-stack' }, el('span', { text: `${o.user_name} • ${o.application_id}` }), el('span', { class: 'cell-sub mono', text: `UTR: ${o.utr || '—'} • ${o.state}` }))),
          el('td', {}, el('div', { class: 'cell-stack' }, el('span', { class: 'mono', text: `${formatInr(o.price_charged_inr)} / ${o.wholesale_cost_inr !== null ? formatInr(o.wholesale_cost_inr) : '—'}` }), el('span', { class: 'cell-sub mono', text: o.net_profit_inr !== null ? `Profit ${formatInr(o.net_profit_inr)}` : o.payment_status }))),
          el('td', {}, statusBadge(o.order_status)),
          el('td', {}, actions)
        )
      );
    }
    tbl.appendChild(tbody);
    wrap.appendChild(tbl);
    enableMobileCards(wrap);
    container.appendChild(wrap);
  }

  function renderResets() {
    const container = $('admResetsContainer');
    clear(container);
    const pendingCount = state.resets.filter((r) => r.status === 'PAYMENT_SUBMITTED').length;
    $('admResetCount').textContent = String(pendingCount);
    if (!state.resets.length) {
      container.appendChild(
        renderEmptyState({
          iconPaths: ['M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5'],
          tone: 'pending',
          title: 'No pending requests',
          description: 'No customer SMS password reset requests are awaiting review.',
        })
      );
      return;
    }

    const wrap = el('div', { class: 'table-wrap' });
    const tbl = el('table');
    tbl.appendChild(
      el('thead', {}, el('tr', {}, ['Reset Code', 'User / App', 'Amount / UTR', 'Status', 'Actions'].map((h) => el('th', { text: h }))))
    );
    const tbody = el('tbody');
    for (const r of state.resets) {
      const actions = el('div', { class: 'cell-actions' });
      if (r.status === 'PAYMENT_SUBMITTED' || r.status === 'SUBMISSION_FAILED') {
        actions.appendChild(
          el('button', {
            type: 'button',
            class: 'btn btn-primary btn-sm',
            text: r.status === 'SUBMISSION_FAILED' ? 'Retry Send' : 'Approve & Send SMS',
            onClick: async () => {
              try {
                await request(`/api/admin/password-resets/${r.id}/approve`, {
                  method: 'POST',
                  body: { retry: r.status === 'SUBMISSION_FAILED' },
                });
                toast('Password reset SMS dispatched.', 'success');
                refreshAll();
              } catch (err) {
                toast(err.message, 'danger');
                refreshAll();
              }
            },
          })
        );
      }
      if (r.status === 'PAYMENT_SUBMITTED') {
        actions.appendChild(
          el('button', {
            type: 'button',
            class: 'btn btn-danger btn-sm',
            text: 'Reject',
            onClick: () =>
              openRejectModal(`Reject Reset — ${r.reset_code}`, `/api/admin/password-resets/${r.id}/reject`, refreshAll),
          })
        );
      }
      tbody.appendChild(
        el(
          'tr',
          {},
          el('td', { class: 'mono', text: r.reset_code }),
          el('td', {}, el('div', { class: 'cell-stack' }, el('span', { text: r.user_name || '—' }), el('span', { class: 'cell-sub mono', text: `${r.order_code} • ${r.application_id}` }))),
          el('td', {}, el('div', { class: 'cell-stack' }, el('span', { class: 'mono', text: formatInr(r.price_charged_inr) }), el('span', { class: 'cell-sub mono', text: r.utr || '—' }))),
          el('td', {}, statusBadge(r.status)),
          el('td', {}, actions)
        )
      );
    }
    tbl.appendChild(tbody);
    wrap.appendChild(tbl);
    enableMobileCards(wrap);
    container.appendChild(wrap);
  }

  async function openUserServicePricesModal(u) {
    const searchInput = el('input', {
      class: 'input table-search',
      type: 'search',
      placeholder: 'Search service name, slug, or category…',
      'aria-label': 'Search services for custom pricing',
    });
    const customOnlyChk = el('input', { type: 'checkbox' });
    const countBadge = el('span', { class: 'badge badge-info mono', text: 'Loading…' });
    const tableMount = el('div', { class: 'stack' });
    const resetAllBtn = el('button', {
      type: 'button',
      class: 'btn btn-danger btn-sm',
      text: 'Reset All to Global',
      disabled: true,
    });

    const toolbar = el(
      'div',
      { class: 'table-toolbar' },
      searchInput,
      el(
        'label',
        { class: 'row', style: 'gap:6px;font-size:12.5px;color:var(--text-secondary);cursor:pointer;white-space:nowrap;' },
        customOnlyChk,
        'Custom only'
      ),
      countBadge,
      resetAllBtn
    );

    const backdrop = openModal({
      title: `Service Charges — ${u.name}`,
      subtitle: `${u.email} • Set custom per-service prices just for this user (blank or Reset uses global price).`,
      wide: true,
      bodyNodes: [
        el('div', { class: 'banner banner-info', text: 'Custom charges apply strictly server-side to this user across the catalog, LL Exam Pass, Password Resets, and Quick Services (other users keep global pricing).' }),
        toolbar,
        tableMount,
      ],
      footerNodes: [
        el('button', { type: 'button', class: 'btn btn-secondary', text: 'Close', onClick: () => closeModal() }),
      ],
    });
    const dlg = backdrop && backdrop.querySelector('.modal-dialog');
    if (dlg) dlg.classList.add('modal-dialog-xl');

    let rows = [];

    function renderRows() {
      clear(tableMount);
      const q = searchInput.value.trim().toLowerCase();
      const customOnly = customOnlyChk.checked;
      const customTotal = rows.filter((r) => r.custom_price_inr !== null).length;
      countBadge.textContent = `${customTotal} custom / ${rows.length}`;
      resetAllBtn.disabled = customTotal === 0;

      const filtered = rows.filter((r) => {
        if (customOnly && r.custom_price_inr === null) return false;
        if (!q) return true;
        return (
          r.name.toLowerCase().includes(q) ||
          r.slug.toLowerCase().includes(q) ||
          r.categoryName.toLowerCase().includes(q)
        );
      });

      if (!filtered.length) {
        tableMount.appendChild(
          el('p', { class: 'field-hint', text: customOnly ? 'No custom prices set for this user yet. Uncheck "Custom only" to edit any service.' : 'No matching services.' })
        );
        return;
      }

      const wrap = el('div', { class: 'table-wrap', style: 'max-height:52vh;overflow-y:auto;' });
      const tbl = el('table');
      tbl.appendChild(
        el(
          'thead',
          {},
          el('tr', {}, ['Service', 'Category', 'Wholesale', 'Global', 'User Price (₹)', 'Margin', 'Actions'].map((h) => el('th', { text: h })))
        )
      );
      const tbody = el('tbody');

      for (const s of filtered) {
        const hasCustom = s.custom_price_inr !== null;
        const priceInput = el('input', {
          class: 'input mono',
          type: 'number',
          step: '0.01',
          min: '0',
          max: '50000',
          style: 'width:110px;padding:6px 8px;',
          placeholder: String(s.global_price_inr),
          value: hasCustom ? String(s.custom_price_inr) : '',
          'aria-label': `Custom price for ${s.name}`,
        });
        const marginCell = el('td', {
          class: `mono ${s.margin_inr >= 0 ? 'tx-credit' : 'tx-debit'}`,
          text: formatInr(s.margin_inr),
        });
        const updateMarginPreview = () => {
          const raw = priceInput.value.trim();
          const eff = raw === '' ? s.global_price_inr : Number(raw);
          if (!Number.isFinite(eff)) return;
          const m = Math.round((eff - s.wholesale_price_inr) * 100) / 100;
          marginCell.textContent = formatInr(m);
          marginCell.className = `mono ${m >= 0 ? 'tx-credit' : 'tx-debit'}`;
        };
        priceInput.addEventListener('input', updateMarginPreview);

        const saveBtn = el('button', {
          type: 'button',
          class: 'btn btn-primary btn-sm',
          text: 'Save',
          onClick: async () => {
            const raw = priceInput.value.trim();
            saveBtn.disabled = true;
            try {
              const res = raw === ''
                ? await request(`/api/admin/users/${u.id}/service-prices/${encodeURIComponent(s.slug)}`, { method: 'DELETE' })
                : await request(`/api/admin/users/${u.id}/service-prices/${encodeURIComponent(s.slug)}`, {
                    method: 'PUT',
                    body: { retail_price_inr: Number(raw) },
                  });
              s.custom_price_inr = res.data.custom_price_inr;
              s.effective_price_inr = res.data.effective_price_inr;
              s.margin_inr = Math.round((s.effective_price_inr - s.wholesale_price_inr) * 100) / 100;
              toast(
                s.custom_price_inr !== null
                  ? `Set ${s.name} to ${formatInr(s.custom_price_inr)} for ${u.name}.`
                  : `Reset ${s.name} to global price (${formatInr(s.global_price_inr)}).`,
                'success'
              );
              renderRows();
              loadUsers();
            } catch (err) {
              toast(err.message, 'danger');
            } finally {
              saveBtn.disabled = false;
            }
          },
        });

        const resetBtn = hasCustom
          ? el('button', {
              type: 'button',
              class: 'btn btn-ghost btn-sm',
              text: 'Reset',
              onClick: async () => {
                resetBtn.disabled = true;
                try {
                  const res = await request(`/api/admin/users/${u.id}/service-prices/${encodeURIComponent(s.slug)}`, {
                    method: 'DELETE',
                  });
                  s.custom_price_inr = null;
                  s.effective_price_inr = res.data.effective_price_inr;
                  s.margin_inr = Math.round((s.effective_price_inr - s.wholesale_price_inr) * 100) / 100;
                  toast(`Reset ${s.name} to global price.`, 'info');
                  renderRows();
                  loadUsers();
                } catch (err) {
                  toast(err.message, 'danger');
                } finally {
                  resetBtn.disabled = false;
                }
              },
            })
          : null;

        tbody.appendChild(
          el(
            'tr',
            {},
            el(
              'td',
              {},
              el(
                'div',
                { class: 'cell-stack' },
                el(
                  'div',
                  { class: 'row', style: 'gap:6px;flex-wrap:nowrap;' },
                  el('span', { style: 'font-weight:600;', text: s.name }),
                  hasCustom ? el('span', { class: 'badge badge-info', text: 'Custom' }) : null
                ),
                el('span', { class: 'mono cell-sub', text: s.slug })
              )
            ),
            el('td', { class: 'cell-sub', text: s.categoryName }),
            el('td', { class: 'mono cell-sub', text: formatInr(s.wholesale_price_inr) }),
            el('td', { class: 'mono cell-sub', text: formatInr(s.global_price_inr) }),
            el('td', {}, priceInput),
            marginCell,
            el('td', {}, el('div', { class: 'cell-actions' }, saveBtn, resetBtn))
          )
        );
      }

      tbl.appendChild(tbody);
      wrap.appendChild(tbl);
      enableMobileCards(wrap);
      tableMount.appendChild(wrap);
    }

    searchInput.addEventListener('input', renderRows);
    customOnlyChk.addEventListener('change', renderRows);
    resetAllBtn.addEventListener('click', async () => {
      resetAllBtn.disabled = true;
      try {
        await request(`/api/admin/users/${u.id}/service-prices`, { method: 'DELETE' });
        rows.forEach((r) => {
          r.custom_price_inr = null;
          r.effective_price_inr = r.global_price_inr;
          r.margin_inr = Math.round((r.global_price_inr - r.wholesale_price_inr) * 100) / 100;
        });
        toast(`Cleared all custom prices for ${u.name}.`, 'info');
        renderRows();
        loadUsers();
      } catch (err) {
        toast(err.message, 'danger');
        renderRows();
      }
    });

    try {
      const res = await request(`/api/admin/users/${u.id}/service-prices`);
      rows = res.data.services || [];
      renderRows();
    } catch (err) {
      countBadge.textContent = 'Error';
      tableMount.appendChild(el('div', { class: 'banner banner-danger', text: err.message || 'Could not load user service prices.' }));
    }
  }

  function openDeleteUserModal(u) {
    const expectedEmail = String(u.email || '').trim().toLowerCase();
    const errBanner = el('div', { class: 'banner banner-danger', role: 'alert', hidden: true });
    const confirmInput = el('input', {
      id: 'admDeleteConfirmEmail',
      class: 'input mono',
      type: 'email',
      autocomplete: 'off',
      placeholder: u.email,
    });
    const deleteBtn = el('button', {
      type: 'submit',
      form: 'admDeleteUserForm',
      class: 'btn btn-danger',
      text: 'Delete Permanently',
      disabled: true,
    });
    let submitting = false;
    const syncBtn = () => {
      if (submitting) return;
      deleteBtn.disabled = confirmInput.value.trim().toLowerCase() !== expectedEmail;
    };
    confirmInput.addEventListener('input', () => {
      errBanner.hidden = true;
      syncBtn();
    });

    const summary = el(
      'div',
      { class: 'card-subtle kv-list' },
      el('span', { class: 'kv-key', text: 'User' }),
      el('span', { class: 'kv-val', text: u.name }),
      el('span', { class: 'kv-key', text: 'Email' }),
      el('span', { class: 'kv-val mono', text: u.email }),
      el('span', { class: 'kv-key', text: 'Wallet Balance' }),
      el('span', { class: 'kv-val mono', text: formatInr(u.wallet_balance_inr || 0) }),
      el('span', { class: 'kv-key', text: 'LL Exam Orders' }),
      el('span', { class: 'kv-val mono', text: String(u.order_count || 0) }),
      el('span', { class: 'kv-key', text: 'Service Orders' }),
      el('span', { class: 'kv-val mono', text: String(u.service_order_count || 0) }),
      el('span', { class: 'kv-key', text: 'Top-up Requests' }),
      el('span', { class: 'kv-val mono', text: String(u.topup_count || 0) }),
      el('span', { class: 'kv-key', text: 'Wallet Entries' }),
      el('span', { class: 'kv-val mono', text: String(u.wallet_tx_count || 0) })
    );

    const form = el(
      'form',
      {
        id: 'admDeleteUserForm',
        class: 'stack',
        onSubmit: async (e) => {
          e.preventDefault();
          if (confirmInput.value.trim().toLowerCase() !== expectedEmail) return;
          errBanner.hidden = true;
          submitting = true;
          deleteBtn.disabled = true;
          deleteBtn.textContent = 'Deleting...';
          try {
            const res = await request(`/api/admin/users/${u.id}`, {
              method: 'DELETE',
              body: { confirm_email: confirmInput.value.trim() },
            });
            closeModal();
            const dc = res.data?.deleted_counts || {};
            toast(
              `Deleted ${u.name} (${Number(dc.orders || 0) + Number(dc.service_orders || 0)} order(s), ${Number(dc.files_removed || 0)} file(s) removed).`,
              'success',
              5500
            );
            loadUsers();
            refreshAll();
          } catch (err) {
            errBanner.textContent = err.message || 'Could not delete user.';
            errBanner.hidden = false;
            submitting = false;
            deleteBtn.textContent = 'Delete Permanently';
            syncBtn();
          }
        },
      },
      el('div', {
        class: 'banner banner-danger',
        text: 'Permanent action: this deletes the account along with all linked orders, wallet ledger entries, top-up requests, active sessions, and saved files. This cannot be undone.',
      }),
      summary,
      el(
        'div',
        { class: 'field' },
        el('label', { class: 'field-label', for: 'admDeleteConfirmEmail', text: `Type ${u.email} to confirm` }),
        confirmInput,
        el('span', { class: 'field-hint', text: 'Use Disable instead if you only want to block sign-in and keep records.' })
      ),
      errBanner
    );

    openModal({
      title: `Delete User — ${u.name}`,
      subtitle: 'Irreversible account and data deletion',
      bodyNodes: [form],
      footerNodes: [
        deleteBtn,
        el('button', { type: 'button', class: 'btn btn-secondary', text: 'Cancel', onClick: () => closeModal() }),
      ],
    });
  }

  async function loadUsers() {
    const container = $('admUsersContainer');
    clear(container);
    try {
      const res = await request('/api/admin/users');
      const users = res.data.users || [];
      const wrap = el('div', { class: 'table-wrap' });
      const tbl = el('table');
      tbl.appendChild(
        el('thead', {}, el('tr', {}, ['Name', 'Email / Phone', 'Role', 'Wallet', 'Orders', 'Status', 'Action'].map((h) => el('th', { text: h }))))
      );
      const tbody = el('tbody');
      for (const u of users) {
        const isSelf = state.user && u.id === state.user.id;
        const customCnt = Number(u.custom_price_count || 0);
        const priceBtn = el('button', {
          type: 'button',
          class: 'btn btn-secondary btn-sm',
          text: customCnt > 0 ? `Prices (${customCnt})` : 'Prices',
          onClick: () => openUserServicePricesModal(u),
        });
        tbody.appendChild(
          el(
            'tr',
            {},
            el('td', { style: 'font-weight:600;', text: u.name }),
            el(
              'td',
              {},
              el(
                'div',
                { class: 'cell-stack' },
                el('span', { class: 'mono', text: u.email }),
                el('span', { class: 'mono cell-sub', text: u.phone })
              )
            ),
            el('td', {}, el('span', { class: 'badge', text: u.role.toUpperCase() })),
            el('td', { class: 'mono', style: 'font-weight:600;', text: formatInr(u.wallet_balance_inr || 0) }),
            el('td', { class: 'mono', text: String(u.order_count) }),
            el('td', {}, u.is_active ? el('span', { class: 'badge badge-success', text: 'Active' }) : el('span', { class: 'badge badge-danger', text: 'Disabled' })),
            el(
              'td',
              {},
              isSelf
                ? el('div', { class: 'cell-actions' }, el('span', { class: 'cell-sub', text: 'You' }), priceBtn)
                : el(
                    'div',
                    { class: 'cell-actions' },
                    el('button', {
                      type: 'button',
                      class: 'btn btn-primary btn-sm',
                      text: 'Top Up',
                      onClick: () => openUserWalletModal(u),
                    }),
                    priceBtn,
                    u.role === 'user'
                      ? el('button', {
                          type: 'button',
                          class: 'btn btn-secondary btn-sm',
                          text: 'Reset Link',
                          onClick: async (e) => {
                            const btn = e.currentTarget;
                            btn.disabled = true;
                            try {
                              const r = await request(`/api/admin/users/${u.id}/reset-link`, { method: 'POST' });
                              const linkInput = el('input', {
                                class: 'input mono',
                                type: 'text',
                                readonly: true,
                                value: r.data.reset_url,
                                'aria-label': 'Password reset link',
                              });
                              openModal({
                                title: `Reset Link — ${u.name}`,
                                subtitle: 'Single-use link valid for 15 minutes. Share securely with the user.',
                                bodyNodes: [
                                  el('div', { class: 'banner banner-warn', text: 'Once used, all existing sessions for this user are revoked automatically.' }),
                                  linkInput,
                                ],
                                footerNodes: [
                                  el('button', {
                                    type: 'button',
                                    class: 'btn btn-primary',
                                    text: 'Copy Link',
                                    onClick: async () => {
                                      try {
                                        await navigator.clipboard.writeText(r.data.reset_url);
                                        toast('Reset link copied to clipboard.', 'success');
                                      } catch {
                                        linkInput.select();
                                        toast('Selected link — press Ctrl+C to copy.', 'info');
                                      }
                                    },
                                  }),
                                  el('button', { type: 'button', class: 'btn btn-secondary', text: 'Close', onClick: () => closeModal() }),
                                ],
                              });
                            } catch (err) {
                              toast(err.message, 'danger');
                            } finally {
                              btn.disabled = false;
                            }
                          },
                        })
                      : null,
                    el('button', {
                      type: 'button',
                      class: `btn btn-sm ${u.is_active ? 'btn-danger' : 'btn-secondary'}`,
                      text: u.is_active ? 'Disable' : 'Enable',
                      onClick: async () => {
                        try {
                          await request(`/api/admin/users/${u.id}/active`, {
                            method: 'PATCH',
                            body: { is_active: !u.is_active },
                          });
                          toast('User updated.', 'success');
                          loadUsers();
                        } catch (err) {
                          toast(err.message, 'danger');
                        }
                      },
                    }),
                    u.role !== 'admin'
                      ? el('button', {
                          type: 'button',
                          class: 'btn btn-danger btn-sm',
                          text: 'Delete',
                          'aria-label': `Delete user ${u.name}`,
                          onClick: () => openDeleteUserModal(u),
                        })
                      : null
                  )
            )
          )
        );
      }
      tbl.appendChild(tbody);
      wrap.appendChild(tbl);
      enableMobileCards(wrap);
      container.appendChild(wrap);
    } catch (err) {
      toast(err.message, 'danger');
    }
  }

  let cachedCatalogServices = [];
  let cachedCatalogUsers = [];
  let selectedCatalogUserId = null;
  let cachedUserPriceMap = new Map();
  let cachedLastSync = null;
  let cachedSyncSchedule = null;

  function renderCatalogSyncBanner() {
    const banner = $('admCatalogSyncBanner');
    if (!banner) return;
    const sched = cachedSyncSchedule;
    const schedText = sched && sched.enabled
      ? `Auto-check daily at ${String(sched.hour_ist).padStart(2, '0')}:00 IST`
      : 'Auto-check disabled';

    if (!cachedLastSync) {
      banner.className = 'banner banner-info';
      banner.textContent = `No sync recorded yet. ${schedText}. Click Sync Now to check all 82 services immediately.`;
      banner.hidden = false;
      return;
    }

    const s = cachedLastSync;
    if (s.status === 'FAILED') {
      banner.className = 'banner banner-warn';
      banner.textContent = `Last check failed (${formatIst(s.created_at)}): ${s.error_message || 'Upstream error.'} Existing portal statuses were preserved. · ${schedText}.`;
      banner.hidden = false;
      return;
    }

    const extras = [];
    if (s.upstream_offline_count > 0) extras.push(`${s.upstream_offline_count} offline upstream`);
    if (s.admin_paused_count > 0) extras.push(`${s.admin_paused_count} admin paused`);
    if (s.total_changes > 0) extras.push(`${s.total_changes} changes`);
    banner.className = s.upstream_offline_count > 0 ? 'banner banner-warn' : 'banner banner-success';
    banner.textContent = `Last checked: ${formatIst(s.created_at)} (${s.reason}) · ${s.active_count} active / ${s.inactive_count} inactive${extras.length ? ` · ${extras.join(', ')}` : ''} · ${schedText}.`;
    banner.hidden = false;
  }

  function renderSyncLogsTable(logs) {
    const container = $('admSyncLogsContainer');
    if (!container) return;
    clear(container);
    if (!logs || !logs.length) {
      container.appendChild(el('p', { class: 'field-hint', text: 'No daily sync runs recorded yet.' }));
      return;
    }
    const wrap = el('div', { class: 'table-wrap' });
    const tbl = el('table');
    tbl.appendChild(
      el('thead', {}, el('tr', {}, ['Time (IST)', 'Trigger', 'Mode', 'Active / Inactive', 'Changes / Error', 'Status'].map((h) => el('th', { text: h }))))
    );
    const tbody = el('tbody');
    for (const log of logs) {
      let detail = 'No changes';
      if (log.status === 'FAILED') {
        detail = log.error_message || 'Upstream error';
      } else if (log.total_changes > 0) {
        const preview = (log.changes || [])
          .slice(0, 3)
          .map((c) => {
            if (c.type === 'price_changed') return `${c.slug}: ₹${c.from}→₹${c.to}`;
            if (c.type === 'switched_to_manual') return `${c.slug}: auto-manual${c.admin_paused ? ' (admin paused)' : ''}`;
            if (c.type === 'user_price_reduced') return `${c.slug} (u#${c.user_id}): ₹${c.from}→₹${c.to} (-${c.wholesale_drop_pct}%)`;
            return `${c.slug}: ${c.type}`;
          })
          .join(', ');
        detail = `${log.total_changes} change(s)${preview ? ` — ${preview}` : ''}`;
      }
      tbody.appendChild(
        el(
          'tr',
          {},
          el('td', { class: 'mono cell-sub ts-cell', text: formatIst(log.created_at) }),
          el('td', { class: 'cell-sub', text: log.reason }),
          el('td', { class: 'mono cell-sub', text: String(log.mode || '').toUpperCase() }),
          el('td', { class: 'mono cell-sub', text: log.status === 'SUCCESS' ? `${log.active_count} / ${log.inactive_count}` : '—' }),
          el('td', { class: 'cell-sub meta-cell', text: detail }),
          el('td', {}, el('span', { class: `badge ${log.status === 'SUCCESS' ? 'badge-success' : 'badge-danger'}`, text: log.status }))
        )
      );
    }
    tbl.appendChild(tbody);
    wrap.appendChild(tbl);
    enableMobileCards(wrap);
    container.appendChild(wrap);
  }

  function renderCatalogUserBanner() {
    const banner = $('admCatalogUserBanner');
    const resetAllBtn = $('admCatalogResetAllBtn');
    if (!banner || !resetAllBtn) return;
    if (!selectedCatalogUserId) {
      banner.hidden = true;
      resetAllBtn.hidden = true;
      return;
    }
    const u = cachedCatalogUsers.find((x) => String(x.id) === String(selectedCatalogUserId));
    const customCount = Array.from(cachedUserPriceMap.values()).filter((v) => v !== null).length;
    banner.textContent = `Editing individual prices for ${u ? `${u.name} (${u.email})` : `User #${selectedCatalogUserId}`} · ${customCount} custom override${customCount === 1 ? '' : 's'}. Blank or Reset uses the global price.`;
    banner.hidden = false;
    resetAllBtn.hidden = customCount === 0;
  }

  function renderAdminCatalog() {
    const container = $('admCatalogContainer');
    clear(container);
    renderCatalogUserBanner();
    const isPerUser = Boolean(selectedCatalogUserId);
    const q = ($('admCatalogSearch')?.value || '').trim().toLowerCase();
    const list = q
      ? cachedCatalogServices.filter(
          (s) =>
            s.name.toLowerCase().includes(q) ||
            s.slug.toLowerCase().includes(q) ||
            s.categoryName.toLowerCase().includes(q)
        )
      : cachedCatalogServices;

    $('admCatalogCount').textContent = String(cachedCatalogServices.length);
    const wrap = el('div', { class: 'table-wrap' });
    const tbl = el('table');
    tbl.appendChild(
      el(
        'thead',
        {},
        el(
          'tr',
          {},
          (isPerUser
            ? ['Service / Slug', 'Category', 'Wholesale', 'Global', 'User Price (₹)', 'Margin', 'Actions']
            : ['Service / Slug', 'Category', 'Wholesale', 'Retail Price (₹)', 'Margin', 'Mode', 'Status', 'Save']
          ).map((h) => el('th', { text: h }))
        )
      )
    );
    const tbody = el('tbody');
    for (const s of list) {
      if (isPerUser) {
        const customPrice = cachedUserPriceMap.has(s.slug) ? cachedUserPriceMap.get(s.slug) : null;
        const hasCustom = customPrice !== null;
        const effPrice = hasCustom ? customPrice : s.retailPriceInr;
        const initMargin = Math.round((effPrice - s.wholesalePriceInr) * 100) / 100;

        const priceInput = el('input', {
          type: 'number',
          class: 'input mono',
          style: 'width:104px;min-height:34px;padding:4px 8px;',
          step: '0.01',
          min: '0',
          max: '50000',
          placeholder: String(s.retailPriceInr),
          value: hasCustom ? String(customPrice) : '',
          'aria-label': `Individual price for ${s.name}`,
        });
        const marginCell = el('td', {
          class: `mono ${initMargin >= 0 ? 'tx-credit' : 'tx-debit'}`,
          text: formatInr(initMargin),
        });
        priceInput.addEventListener('input', () => {
          const raw = priceInput.value.trim();
          const v = raw === '' ? s.retailPriceInr : Number(raw);
          if (!Number.isFinite(v)) return;
          const m = Math.round((v - s.wholesalePriceInr) * 100) / 100;
          marginCell.textContent = formatInr(m);
          marginCell.className = `mono ${m >= 0 ? 'tx-credit' : 'tx-debit'}`;
        });

        const saveBtn = el('button', {
          type: 'button',
          class: 'btn btn-primary btn-sm',
          text: 'Save',
          onClick: async () => {
            const raw = priceInput.value.trim();
            saveBtn.disabled = true;
            try {
              const res = raw === ''
                ? await request(`/api/admin/users/${selectedCatalogUserId}/service-prices/${encodeURIComponent(s.slug)}`, { method: 'DELETE' })
                : await request(`/api/admin/users/${selectedCatalogUserId}/service-prices/${encodeURIComponent(s.slug)}`, {
                    method: 'PUT',
                    body: { retail_price_inr: Number(raw) },
                  });
              cachedUserPriceMap.set(s.slug, res.data.custom_price_inr);
              toast(
                res.data.custom_price_inr !== null
                  ? `Saved individual price ${formatInr(res.data.custom_price_inr)} for ${s.name}.`
                  : `Reset ${s.name} to global price (${formatInr(s.retailPriceInr)}).`,
                'success'
              );
              renderAdminCatalog();
            } catch (err) {
              toast(err.message, 'danger');
            } finally {
              saveBtn.disabled = false;
            }
          },
        });
        const resetBtn = hasCustom
          ? el('button', {
              type: 'button',
              class: 'btn btn-ghost btn-sm',
              text: 'Reset',
              onClick: async () => {
                resetBtn.disabled = true;
                try {
                  await request(`/api/admin/users/${selectedCatalogUserId}/service-prices/${encodeURIComponent(s.slug)}`, { method: 'DELETE' });
                  cachedUserPriceMap.set(s.slug, null);
                  toast(`Reset ${s.name} to global price.`, 'info');
                  renderAdminCatalog();
                } catch (err) {
                  toast(err.message, 'danger');
                } finally {
                  resetBtn.disabled = false;
                }
              },
            })
          : null;

        tbody.appendChild(
          el(
            'tr',
            {},
            el(
              'td',
              {},
              el(
                'div',
                { class: 'cell-stack' },
                el(
                  'div',
                  { class: 'row', style: 'gap:6px;flex-wrap:nowrap;' },
                  el('span', { style: 'font-weight:600;', text: s.name }),
                  hasCustom ? el('span', { class: 'badge badge-info', text: 'Custom' }) : null
                ),
                el('span', { class: 'cell-sub mono', text: `${s.method} · ${s.slug}` })
              )
            ),
            el('td', { class: 'cell-sub', text: s.categoryName }),
            el('td', { class: 'mono cell-sub', text: formatInr(s.wholesalePriceInr) }),
            el('td', { class: 'mono cell-sub', text: formatInr(s.retailPriceInr) }),
            el('td', {}, priceInput),
            marginCell,
            el('td', {}, el('div', { class: 'cell-actions' }, saveBtn, resetBtn))
          )
        );
        continue;
      }

      const priceInput = el('input', {
        type: 'number',
        class: 'input mono',
        style: 'width:104px;min-height:34px;padding:4px 8px;',
        step: '0.5',
        min: '0',
        max: '50000',
        value: String(s.retailPriceInr),
        'aria-label': `Retail price for ${s.name}`,
      });
      const isManual = s.fulfillmentMode === 'manual';
      const isUpstreamDown = s.upstreamAvailable === false;
      const isAdminPaused = Boolean(s.adminDisabled);
      const modeCell = s.isLockedManual
        ? el('span', { class: 'badge badge-warn', title: 'Local manual desk service (cannot relay to PrimeAPI)', text: 'Manual Desk' })
        : el('button', {
            type: 'button',
            class: 'btn btn-sm btn-secondary',
            'aria-pressed': String(isManual),
            style: isManual
              ? 'border-color:var(--status-warn-border);background:var(--status-warn-bg);color:var(--status-warn);'
              : 'border-color:var(--status-info-border);background:var(--status-info-bg);color:var(--status-info);',
            title: isManual ? 'Click to switch back to PrimeAPI' : 'Click to switch to Manual Desk (no API relay)',
            text: isManual ? 'Manual Desk' : 'API',
            onClick: async (e) => {
              const btn = e.currentTarget;
              btn.disabled = true;
              const nextMode = isManual ? 'api' : 'manual';
              try {
                const resp = await request(`/api/admin/services/${encodeURIComponent(s.slug)}`, {
                  method: 'PATCH',
                  body: { fulfillment_mode: nextMode },
                });
                if (resp.data?.warning) {
                  toast(resp.data.warning, 'info', 6000);
                } else {
                  toast(
                    `${s.name} switched to ${nextMode === 'manual' ? 'Manual Desk (no PrimeAPI relay)' : 'API'}.`,
                    'success'
                  );
                }
                loadAdminCatalog();
              } catch (err) {
                toast(err.message, 'danger');
                btn.disabled = false;
              }
            },
          });
      const toggleBtn = el('button', {
        type: 'button',
        class: `btn btn-sm ${isAdminPaused ? 'btn-danger' : 'btn-secondary'}`,
        text: isAdminPaused ? 'Admin Paused' : !isManual && isUpstreamDown ? 'Pause Locally' : 'Enabled',
        onClick: async () => {
          toggleBtn.disabled = true;
          try {
            const resp = await request(`/api/admin/services/${encodeURIComponent(s.slug)}`, {
              method: 'PATCH',
              body: { is_enabled: isAdminPaused },
            });
            if (resp.data?.warning) {
              toast(resp.data.warning, 'info', 6000);
            } else {
              toast(`${s.name} ${isAdminPaused ? 'unpaused' : 'paused'}.`, 'success');
            }
            loadAdminCatalog();
          } catch (err) {
            toast(err.message, 'danger');
            toggleBtn.disabled = false;
          }
        },
      });
      const statusCell = el(
        'div',
        { class: 'cell-stack', style: 'gap:4px;' },
        isUpstreamDown && !isManual ? el('span', { class: 'badge badge-warn', text: 'Upstream Offline' }) : null,
        isUpstreamDown && isManual ? el('span', { class: 'badge badge-info', text: 'API Off · Manual OK' }) : null,
        toggleBtn
      );
      const saveBtn = el('button', {
        type: 'button',
        class: 'btn btn-primary btn-sm',
        text: 'Save',
        onClick: async () => {
          saveBtn.disabled = true;
          try {
            await request(`/api/admin/services/${encodeURIComponent(s.slug)}`, {
              method: 'PATCH',
              body: { retail_price_inr: Number(priceInput.value) },
            });
            toast(`Updated ${s.name} price to ₹${Number(priceInput.value).toFixed(2)}.`, 'success');
            loadAdminCatalog();
          } catch (err) {
            toast(err.message, 'danger');
          } finally {
            saveBtn.disabled = false;
          }
        },
      });
      tbody.appendChild(
        el(
          'tr',
          {},
          el('td', {}, el('div', { class: 'cell-stack' }, el('span', { style: 'font-weight:600;', text: s.name }), el('span', { class: 'cell-sub mono', text: `${s.method} · ${s.slug} (${s.orderCount} runs)` }))),
          el('td', { class: 'cell-sub', text: s.categoryName }),
          el('td', { class: 'mono cell-sub', text: formatInr(s.wholesalePriceInr) }),
          el('td', {}, priceInput),
          el('td', { class: `mono ${s.marginInr >= 0 ? 'tx-credit' : 'tx-debit'}`, text: formatInr(s.marginInr) }),
          el('td', {}, modeCell),
          el('td', {}, statusCell),
          el('td', {}, saveBtn)
        )
      );
    }
    tbl.appendChild(tbody);
    wrap.appendChild(tbl);
    enableMobileCards(wrap);
    container.appendChild(wrap);
  }

  async function loadSelectedCatalogUserPrices(userId) {
    selectedCatalogUserId = userId ? String(userId) : null;
    cachedUserPriceMap = new Map();
    if (selectedCatalogUserId) {
      try {
        const res = await request(`/api/admin/users/${encodeURIComponent(selectedCatalogUserId)}/service-prices`);
        for (const row of res.data.services || []) {
          cachedUserPriceMap.set(row.slug, row.custom_price_inr);
        }
      } catch (err) {
        toast(err.message || 'Could not load user prices.', 'danger');
      }
    }
    renderAdminCatalog();
    populateCatalogUserDropdown();
  }

  function closeCatalogUserMenu() {
    const menu = $('admCatalogUserMenu');
    const trigger = $('admCatalogUserTrigger');
    if (menu) menu.hidden = true;
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
  }

  function populateCatalogUserDropdown() {
    const sel = $('admCatalogUserSelect');
    const menu = $('admCatalogUserMenu');
    const labelEl = $('admCatalogUserTriggerLabel');
    if (!sel || !menu || !labelEl) return;

    const prev = selectedCatalogUserId || '';
    const activeUsers = cachedCatalogUsers
      .filter((u) => Boolean(u.is_active))
      .sort((a, b) => (a.role === b.role ? String(a.name).localeCompare(String(b.name)) : a.role === 'user' ? -1 : 1));

    clear(sel);
    clear(menu);
    sel.appendChild(el('option', { value: '', text: 'Global Default (All Users)' }));

    const selectedUser = prev ? activeUsers.find((u) => String(u.id) === prev) : null;
    labelEl.textContent = selectedUser ? `${selectedUser.name}` : 'Global Default (All Users)';

    const makeOption = ({ value, primary, secondary = null, badgeText = null, badgeCls = 'badge-info', selected = false }) => {
      const btn = el(
        'button',
        {
          type: 'button',
          class: `glass-select-option${selected ? ' is-selected' : ''}`,
          role: 'option',
          'aria-selected': String(selected),
          onClick: () => {
            sel.value = value;
            closeCatalogUserMenu();
            loadSelectedCatalogUserPrices(value);
          },
        },
        el(
          'span',
          { class: 'glass-select-opt-text' },
          el('span', { class: 'glass-select-opt-name', text: primary }),
          secondary ? el('span', { class: 'glass-select-opt-sub mono', text: secondary }) : null
        ),
        badgeText ? el('span', { class: `badge ${badgeCls}`, text: badgeText }) : null
      );
      return btn;
    };

    menu.appendChild(
      makeOption({
        value: '',
        primary: 'Global Default (All Users)',
        secondary: 'Used when no custom price is set',
        selected: !selectedUser,
      })
    );

    for (const u of activeUsers) {
      const cnt = Number(u.custom_price_count || 0);
      const opt = el('option', { value: String(u.id), text: `${u.name} (${u.email})` });
      if (String(u.id) === prev) opt.selected = true;
      sel.appendChild(opt);

      menu.appendChild(
        makeOption({
          value: String(u.id),
          primary: u.name,
          secondary: u.email,
          badgeText: cnt > 0 ? `${cnt} custom` : u.role === 'admin' ? 'Admin' : null,
          badgeCls: cnt > 0 ? 'badge-info' : 'badge-warn',
          selected: Boolean(selectedUser && selectedUser.id === u.id),
        })
      );
    }
  }

  async function loadAdminCatalog() {
    try {
      const [res, logsRes, usersRes] = await Promise.all([
        request('/api/admin/services'),
        request('/api/admin/services/sync-logs?limit=15'),
        request('/api/admin/users'),
      ]);
      cachedCatalogServices = res.data.services || [];
      cachedCatalogUsers = usersRes.data.users || [];
      cachedLastSync = res.data.last_sync || null;
      cachedSyncSchedule = res.data.sync_schedule || null;
      populateCatalogUserDropdown();
      renderCatalogSyncBanner();
      if (selectedCatalogUserId) {
        await loadSelectedCatalogUserPrices(selectedCatalogUserId);
      } else {
        renderAdminCatalog();
      }
      renderSyncLogsTable(logsRes.data.logs || []);
    } catch (err) {
      toast(err.message, 'danger');
    }
  }

  async function loadAdminServiceAudit() {
    const sumBox = $('admSvcAuditSummary');
    const auditBox = $('admSvcAuditContainer');
    if (!auditBox) return;
    clear(auditBox);
    if (sumBox) clear(sumBox);
    const q = ($('admSvcAuditSearch')?.value || '').trim();
    const st = $('admSvcAuditStatusFilter')?.value || '';
    const ev = $('admSvcAuditEventFilter')?.value || '';
    try {
      const res = await request(
        `/api/admin/service-audit?q=${encodeURIComponent(q)}&status=${encodeURIComponent(st)}&event=${encodeURIComponent(ev)}&limit=150`
      );
      const s = res.data.summary || {};
      const logs = res.data.logs || [];

      if (sumBox) {
        const cards = [
          ['Total Events', String(s.total_events || 0), 'All recorded actions'],
          ['Success Rate', s.success_rate_pct !== null && s.success_rate_pct !== undefined ? `${s.success_rate_pct}%` : '—', `${s.ok_count || 0} succeeded`],
          ['Avg Latency', s.avg_duration_ms !== null && s.avg_duration_ms !== undefined ? `${s.avg_duration_ms} ms` : '—', 'Execution time'],
          ['Blocked / Failed', String((s.blocked_count || 0) + (s.failed_count || 0) + (s.refunded_count || 0)), `${s.blocked_count || 0} blocked · ${s.refunded_count || 0} refunded`],
        ];
        for (const [label, value, sub] of cards) {
          sumBox.appendChild(
            el('div', { class: 'kpi-card' }, el('span', { class: 'kpi-label', text: label }), el('span', { class: 'kpi-value', style: 'font-size:22px;', text: value }), el('span', { class: 'kpi-sub', text: sub }))
          );
        }
      }

      if (!logs.length) {
        auditBox.appendChild(
          renderEmptyState({
            iconPaths: ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z'],
            title: 'No matching service audit events',
            description: 'Service runs, callbacks, downloads, blocked calls, and admin price/toggle updates will appear here.',
          })
        );
        return;
      }

      const wrap = el('div', { class: 'table-wrap' });
      const tbl = el('table');
      tbl.appendChild(
        el('thead', {}, el('tr', {}, ['Time (IST)', 'Service', 'Event', 'User', 'Latency', 'Amount', 'Status', 'Details'].map((h) => el('th', { text: h }))))
      );
      const tbody = el('tbody');
      const badgeCls = (status) =>
        status === 'OK' ? 'badge-success' : status === 'PENDING' ? 'badge-warn' : status === 'REFUNDED' ? 'badge-info' : 'badge-danger';
      for (const l of logs) {
        const ms = l.duration_ms !== null && l.duration_ms !== undefined ? Number(l.duration_ms) : null;
        const latencyTone = ms === null ? '' : ms < 250 ? ' is-fast' : ms < 1000 ? ' is-mid' : ' is-slow';
        const summaryStr = String(l.summary_safe || l.order_code || '').trim();
        const summaryNode = summaryStr && summaryStr.includes('=')
          ? el('td', {}, renderInputChips(summaryStr))
          : el('td', { class: 'cell-sub meta-cell', text: summaryStr || '—' });
        tbody.appendChild(
          el(
            'tr',
            {},
            el('td', { class: 'mono cell-sub ts-cell', text: formatIst(l.created_at) }),
            el('td', { class: 'mono', style: 'font-weight:500;white-space:nowrap;', text: l.service_slug }),
            el('td', {}, el('span', { class: 'audit-event-pill mono', text: String(l.event || '').replace(/_/g, ' ') })),
            el('td', { class: 'mono cell-sub', text: l.user_email || l.ip_address || 'system' }),
            el(
              'td',
              {},
              ms !== null && Number.isFinite(ms)
                ? el('span', { class: `latency-pill mono${latencyTone}`, text: `${ms} ms` })
                : el('span', { class: 'cell-sub', text: '—' })
            ),
            el('td', { class: 'mono', style: 'font-weight:500;white-space:nowrap;', text: formatInr(l.price_inr || 0) }),
            el('td', {}, el('span', { class: `badge ${badgeCls(l.status)}`, text: l.status })),
            summaryNode
          )
        );
      }
      tbl.appendChild(tbody);
      wrap.appendChild(tbl);
      enableMobileCards(wrap);
      auditBox.appendChild(wrap);
    } catch (err) {
      toast(err.message, 'danger');
    }
  }

  async function loadAdminServiceLogs() {
    loadAdminServiceAudit();
    const container = $('admSvcLogsContainer');
    clear(container);
    try {
      const res = await request('/api/admin/service-orders');
      const rows = res.data.orders || [];
      if (!rows.length) {
        container.appendChild(
          renderEmptyState({
            iconPaths: ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z'],
            title: 'No quick-service executions yet',
            description: 'Runs from the 83-service catalog will appear here.',
          })
        );
        return;
      }
      const wrap = el('div', { class: 'table-wrap' });
      const tbl = el('table');
      tbl.appendChild(
        el('thead', {}, el('tr', {}, ['Time (IST)', 'Code / User', 'Service', 'Summary', 'Retail / Cost', 'Status', 'File'].map((h) => el('th', { text: h }))))
      );
      const tbody = el('tbody');
      for (const r of rows) {
        const fileCell = r.has_file
          ? r.file_mime && r.file_mime.startsWith('image/')
            ? el('button', {
                type: 'button',
                class: 'btn btn-secondary btn-sm',
                text: 'Photo',
                onClick: () =>
                  openModal({
                    title: `Uploaded Photo — ${r.order_code}`,
                    subtitle: r.service_name,
                    bodyNodes: [el('img', { class: 'proof-img', src: `/api/services/orders/${r.id}/file`, alt: `Uploaded file for ${r.order_code}` })],
                    footerNodes: [
                      el('a', { class: 'btn btn-primary', href: `/api/services/orders/${r.id}/file?download=1`, text: 'Download' }),
                      el('button', { type: 'button', class: 'btn btn-secondary', text: 'Close', onClick: () => closeModal() }),
                    ],
                  }),
              })
            : el('a', { class: 'btn btn-secondary btn-sm', href: `/api/services/orders/${r.id}/file?download=1`, text: 'PDF' })
          : el('span', { class: 'cell-sub', text: '—' });
        tbody.appendChild(
          el(
            'tr',
            {},
            el('td', { class: 'mono cell-sub ts-cell', text: formatIst(r.created_at) }),
            el('td', {}, el('div', { class: 'cell-stack' }, el('span', { class: 'mono', text: r.order_code }), el('span', { class: 'cell-sub mono', text: r.user_email || '' }))),
            el('td', { style: 'font-weight:500;', text: r.service_name }),
            el('td', {}, renderInputChips(r.request_summary)),
            el('td', { class: 'mono cell-sub', text: `${formatInr(r.price_charged_inr)} / ${r.wholesale_cost_inr !== null ? formatInr(r.wholesale_cost_inr) : '—'}` }),
            el('td', {}, statusBadge(r.status)),
            el('td', {}, fileCell)
          )
        );
      }
      tbl.appendChild(tbody);
      wrap.appendChild(tbl);
      enableMobileCards(wrap);
      container.appendChild(wrap);
    } catch (err) {
      toast(err.message, 'danger');
    }
  }

  function tgStatusBadge(status) {
    const map = {
      SENT: { label: 'Sent', cls: 'badge-success' },
      RETRYING: { label: 'Retrying', cls: 'badge-warn' },
      PENDING: { label: 'Pending', cls: 'badge-info' },
      FAILED: { label: 'Failed', cls: 'badge-danger' },
    };
    const meta = map[status] || { label: String(status || 'Unknown'), cls: '' };
    return el(
      'span',
      { class: `badge ${meta.cls}`, style: 'align-self:flex-start;' },
      el('span', { class: 'badge-dot', 'aria-hidden': 'true' }),
      meta.label
    );
  }

  async function loadTelegramStatus() {
    const badge = $('admTgBadge');
    const summary = $('admTgSummary');
    const container = $('admTgLogsContainer');
    const testBtn = $('admTgTestBtn');
    if (!badge || !summary || !container) return;
    clear(summary);
    clear(container);
    try {
      const res = await request('/api/admin/telegram/status?limit=50');
      const d = res.data || {};
      if (d.enabled) {
        badge.className = 'badge badge-success';
        badge.textContent = `Active (${d.admin_count} Admin${d.admin_count === 1 ? '' : 's'})`;
        if (testBtn) testBtn.disabled = false;
      } else if (d.configured && d.config_issue) {
        badge.className = 'badge badge-warn';
        badge.textContent = 'Config Warning';
        if (testBtn) testBtn.disabled = true;
      } else {
        badge.className = 'badge';
        badge.textContent = 'Disabled';
        if (testBtn) testBtn.disabled = true;
      }

      const c = d.counts || {};
      const chips = [
        { cls: 'badge-success', text: `Sent: ${Number(c.sent || 0)}` },
        { cls: 'badge-warn', text: `Retrying: ${Number(c.retrying || 0)}` },
        { cls: 'badge-info', text: `Pending: ${Number(c.pending || 0)}` },
        { cls: 'badge-danger', text: `Failed: ${Number(c.failed || 0)}` },
        { cls: '', text: `Last attempt: ${d.last_attempt_at ? formatIst(d.last_attempt_at) : '—'}` },
      ];
      if (Array.isArray(d.admins_masked) && d.admins_masked.length) {
        chips.push({ cls: '', text: `Chats: ${d.admins_masked.join(', ')}` });
      }
      for (const ch of chips) {
        summary.appendChild(el('span', { class: `badge ${ch.cls}`, text: ch.text }));
      }
      if (d.config_issue) {
        container.appendChild(el('div', { class: 'banner banner-warn', style: 'margin-bottom:var(--sp-3);', text: d.config_issue }));
      }

      const logs = Array.isArray(d.logs) ? d.logs : [];
      if (!logs.length) {
        container.appendChild(
          renderEmptyState({
            iconPaths: ['M22 2L11 13', 'M22 2l-7 20-4-9-9-4 20-7z'],
            title: d.enabled ? 'No Telegram deliveries yet' : 'Telegram notifications disabled',
            description: d.enabled
              ? 'Click Send Test Alert or submit a request to verify dual-admin delivery.'
              : 'Set TELEGRAM_BOT_TOKEN and TELEGRAM_ADMIN_CHAT_IDS in your environment to enable dual-admin alerts.',
          })
        );
        return;
      }

      const wrap = el('div', { class: 'table-wrap' });
      const tbl = el('table');
      tbl.appendChild(
        el('thead', {}, el('tr', {}, ['Time (IST)', 'Request', 'Admin Chat', 'Status / Attempts', 'Error', 'Action'].map((h) => el('th', { text: h }))))
      );
      const tbody = el('tbody');
      for (const l of logs) {
        const actionCell =
          l.status !== 'SENT' && d.enabled
            ? el('button', {
                type: 'button',
                class: 'btn btn-secondary btn-sm',
                text: 'Retry',
                onClick: async (e) => {
                  const btn = e.currentTarget;
                  btn.disabled = true;
                  try {
                    const r = await request(`/api/admin/telegram/retry/${l.id}`, { method: 'POST' });
                    toast(
                      r.data?.status === 'SENT' ? 'Telegram alert delivered!' : `Retry status: ${r.data?.status || 'FAILED'}`,
                      r.data?.status === 'SENT' ? 'success' : 'warn',
                      4000
                    );
                    loadTelegramStatus();
                  } catch (err) {
                    toast(err.message || 'Retry failed.', 'danger');
                    btn.disabled = false;
                  }
                },
              })
            : el('span', { class: 'cell-sub', text: '—' });

        tbody.appendChild(
          el(
            'tr',
            {},
            el('td', { class: 'mono cell-sub ts-cell', text: formatIst(l.last_attempt_at || l.created_at) }),
            el(
              'td',
              {},
              el(
                'div',
                { class: 'cell-stack' },
                el('span', { class: 'mono', style: 'font-weight:600;', text: l.request_ref }),
                el('span', { class: 'cell-sub', text: l.request_type })
              )
            ),
            el('td', { class: 'mono cell-sub', text: l.chat_masked }),
            el(
              'td',
              {},
              el(
                'div',
                { class: 'cell-stack' },
                tgStatusBadge(l.status),
                el('span', { class: 'cell-sub mono', text: `${l.attempt_count}/${l.max_attempts}` })
              )
            ),
            el('td', { class: 'cell-sub', text: l.last_error || '—' }),
            el('td', {}, actionCell)
          )
        );
      }
      tbl.appendChild(tbody);
      wrap.appendChild(tbl);
      enableMobileCards(wrap);
      container.appendChild(wrap);
    } catch (err) {
      badge.className = 'badge badge-danger';
      badge.textContent = 'Error';
      container.appendChild(el('div', { class: 'banner banner-danger', text: err.message || 'Could not load Telegram status.' }));
    }
  }

  async function loadAuditLogs() {
    const container = $('admAuditContainer');
    clear(container);
    try {
      const res = await request('/api/admin/audit-logs');
      const logs = res.data.logs || [];
      const wrap = el('div', { class: 'table-wrap' });
      const tbl = el('table');
      tbl.appendChild(
        el('thead', {}, el('tr', {}, ['Time (IST)', 'Actor', 'Action', 'Target', 'Metadata'].map((h) => el('th', { text: h }))))
      );
      const tbody = el('tbody');
      for (const l of logs) {
        tbody.appendChild(
          el(
            'tr',
            {},
            el('td', { class: 'mono cell-sub ts-cell', text: formatIst(l.created_at) }),
            el('td', { class: 'mono cell-sub', text: l.actor_email || l.ip_address || 'system' }),
            el('td', { class: 'mono', text: l.action }),
            el('td', { class: 'mono cell-sub ts-cell', text: l.entity_id || '—' }),
            el('td', { class: 'mono cell-sub meta-cell', text: l.metadata_json || '—' })
          )
        );
      }
      tbl.appendChild(tbody);
      wrap.appendChild(tbl);
      enableMobileCards(wrap);
      container.appendChild(wrap);
    } catch (err) {
      toast(err.message, 'danger');
    }
  }

  document.addEventListener('DOMContentLoaded', async () => {
    bindTabs();

    $('adminRefreshAllBtn').addEventListener('click', refreshAll);
    if ($('admManualRefreshBtn')) $('admManualRefreshBtn').addEventListener('click', loadManualQueue);
    if ($('admHeroTopupBtn')) $('admHeroTopupBtn').addEventListener('click', openPrimeApiTopup);
    if ($('admPrimeTopupBtn')) $('admPrimeTopupBtn').addEventListener('click', openPrimeApiTopup);
    const soundBtn = $('admAlertsSoundBtn');
    if (soundBtn) {
      syncSoundToggleUi();
      soundBtn.addEventListener('click', () => {
        const nextMuted = !isAlertSoundMuted();
        try {
          if (nextMuted) localStorage.setItem(SOUND_MUTED_KEY, '1');
          else localStorage.removeItem(SOUND_MUTED_KEY);
        } catch {
          // Ignore storage errors.
        }
        syncSoundToggleUi();
        if (!nextMuted) {
          unlockAlertAudio();
          playPaymentRequestChime();
          if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
            Notification.requestPermission().catch(() => {});
          }
          toast('Alert sound enabled.', 'success', 3000);
        } else {
          toast('Alert sound muted.', 'info', 2500);
        }
      });
    }
    const pushBtn = $('admPushBtn');
    const pushTestBtn = $('admPushTestBtn');
    if (pushBtn) {
      pushBtn.addEventListener('click', async () => {
        if (!window.SDPush) return;
        pushBtn.disabled = true;
        try {
          const current = await window.SDPush.getState();
          if (current.subscribed) {
            await window.SDPush.unsubscribe();
            toast('Background push notifications turned off for this device.', 'info', 3500);
          } else {
            await window.SDPush.subscribe();
            playPaymentRequestChime();
            toast('Background push alerts enabled on this device!', 'success', 4500);
          }
        } catch (err) {
          toast(err.message || 'Could not update push notifications.', 'danger', 6000);
        } finally {
          await syncPushUi();
        }
      });
    }
    if (pushTestBtn) {
      pushTestBtn.addEventListener('click', async () => {
        if (!window.SDPush) return;
        pushTestBtn.disabled = true;
        try {
          const r = await window.SDPush.sendTest();
          if (r.sent > 0) {
            toast('Test push notification sent!', 'success', 3500);
          } else {
            toast('Could not deliver test push. Try toggling Push off and back on.', 'warn', 5000);
          }
        } catch (err) {
          toast(err.message || 'Test push failed.', 'danger', 5000);
        } finally {
          pushTestBtn.disabled = false;
        }
      });
    }
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', (evt) => {
        const msg = evt.data;
        if (!msg || !state.user) return;
        if (msg.type === 'sd-push-event') {
          if (msg.kind === 'provider_paused') playProviderPauseChime();
          else playPaymentRequestChime();
          if (msg.title) toast(msg.body ? `${msg.title} — ${msg.body}` : msg.title, msg.kind === 'provider_paused' ? 'warn' : 'info', 8000);
          checkProviderAlerts();
          refreshAll();
        } else if (msg.type === 'sd-push-navigate' && msg.url) {
          applyAdminTabFromUrl(msg.url);
        }
      });
    }
    document.addEventListener('pointerdown', unlockAlertAudio, { once: true, passive: true });
    document.addEventListener('keydown', unlockAlertAudio, { once: true, passive: true });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && state.user) checkProviderAlerts();
    });
    window.addEventListener('pagehide', () => {
      if (alertsPollTimer) {
        clearInterval(alertsPollTimer);
        alertsPollTimer = null;
      }
    });
    const catSearchInput = $('admCatalogSearch');
    if (catSearchInput) catSearchInput.addEventListener('input', renderAdminCatalog);
    const catUserSelect = $('admCatalogUserSelect');
    const catUserTrigger = $('admCatalogUserTrigger');
    const catUserMenu = $('admCatalogUserMenu');
    const catUserPicker = $('admCatalogUserPicker');
    if (catUserSelect) {
      catUserSelect.addEventListener('change', () => {
        loadSelectedCatalogUserPrices(catUserSelect.value);
      });
    }
    if (catUserTrigger && catUserMenu && catUserPicker) {
      catUserTrigger.addEventListener('click', (e) => {
        e.stopPropagation();
        const opening = catUserMenu.hidden;
        catUserMenu.hidden = !opening;
        catUserTrigger.setAttribute('aria-expanded', String(opening));
      });
      document.addEventListener('click', (e) => {
        if (!catUserMenu.hidden && !catUserPicker.contains(e.target)) {
          closeCatalogUserMenu();
        }
      });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !catUserMenu.hidden) {
          closeCatalogUserMenu();
          catUserTrigger.focus();
        }
      });
    }
    const catResetAllBtn = $('admCatalogResetAllBtn');
    if (catResetAllBtn) {
      catResetAllBtn.addEventListener('click', async () => {
        if (!selectedCatalogUserId) return;
        catResetAllBtn.disabled = true;
        try {
          await request(`/api/admin/users/${encodeURIComponent(selectedCatalogUserId)}/service-prices`, { method: 'DELETE' });
          toast('Cleared all custom prices for this user.', 'info');
          await loadSelectedCatalogUserPrices(selectedCatalogUserId);
        } catch (err) {
          toast(err.message, 'danger');
        } finally {
          catResetAllBtn.disabled = false;
        }
      });
    }
    const syncBtn = $('admSyncCatalogBtn');
    const auditRefBtn = $('admSvcAuditRefreshBtn');
    if (auditRefBtn) auditRefBtn.addEventListener('click', loadAdminServiceAudit);
    const auditSearch = $('admSvcAuditSearch');
    if (auditSearch) {
      let aDeb = null;
      auditSearch.addEventListener('input', () => {
        clearTimeout(aDeb);
        aDeb = setTimeout(loadAdminServiceAudit, 240);
      });
    }
    const auditSt = $('admSvcAuditStatusFilter');
    if (auditSt) auditSt.addEventListener('change', loadAdminServiceAudit);
    const auditEv = $('admSvcAuditEventFilter');
    if (auditEv) auditEv.addEventListener('change', loadAdminServiceAudit);
    if (syncBtn) {
      syncBtn.addEventListener('click', async () => {
        syncBtn.disabled = true;
        const origText = syncBtn.textContent;
        syncBtn.textContent = 'Syncing…';
        try {
          const res = await request('/api/admin/services/sync', { method: 'POST' });
          const syncInfo = res.data?.sync;
          toast(
            syncInfo
              ? `Synced ${syncInfo.total_checked} services: ${syncInfo.active_count} active, ${syncInfo.inactive_count} inactive (${res.data.changes_count || 0} changes).`
              : 'Catalog synced.',
            'success',
            5000
          );
          await loadAdminCatalog();
          await checkProviderAlerts();
        } catch (err) {
          toast(err.message || 'Catalog sync failed.', 'danger', 6000);
          await loadAdminCatalog();
        } finally {
          syncBtn.disabled = false;
          syncBtn.textContent = origText;
        }
      });
    }
    let deb = null;
    $('admOrderSearch').addEventListener('input', () => {
      clearTimeout(deb);
      deb = setTimeout(refreshAll, 260);
    });
    $('admOrderStatusFilter').addEventListener('change', refreshAll);
    if ($('admOrderTypeFilter')) $('admOrderTypeFilter').addEventListener('change', renderAllOrders);
    if ($('admTgRefreshBtn')) $('admTgRefreshBtn').addEventListener('click', loadTelegramStatus);
    if ($('admTgTestBtn')) {
      $('admTgTestBtn').addEventListener('click', async () => {
        const btn = $('admTgTestBtn');
        btn.disabled = true;
        try {
          const r = await request('/api/admin/telegram/test', { method: 'POST' });
          toast(
            `Telegram test sent: ${r.data?.sent || 0} delivered, ${r.data?.failed || 0} failed.`,
            (r.data?.failed || 0) === 0 ? 'success' : 'warn',
            5000
          );
          await loadTelegramStatus();
        } catch (err) {
          toast(err.message || 'Telegram test failed.', 'danger', 5000);
          btn.disabled = false;
        }
      });
    }

    $('adminLoginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = $('adminLoginError');
      errBox.hidden = true;
      const btn = $('adminLoginSubmit');
      btn.disabled = true;
      try {
        const res = await request('/api/admin-auth/login', {
          method: 'POST',
          body: {
            identifier: $('adminEmail').value.trim(),
            password: $('adminPass').value,
          },
        });
        if (res.data.user.role !== 'admin') {
          errBox.textContent = 'This account does not have admin privileges.';
          errBox.hidden = false;
          return;
        }
        setCsrfToken(res.data.csrf_token);
        state.user = res.data.user;
        $('adminLoginForm').reset();
        showApp();
        await refreshAll();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.hidden = false;
      } finally {
        btn.disabled = false;
      }
    });

    $('adminLogoutBtn').addEventListener('click', async () => {
      try {
        await request('/api/auth/logout', { method: 'POST' });
      } catch {
        // Ignore.
      }
      setCsrfToken(null);
      state.user = null;
      showGate();
    });

    $('admLlAutoBtn')?.addEventListener('click', () =>
      updateLlExamService({ is_enabled: true, fulfillment_mode: 'api' }, 'LL Exam switched to Auto (API) mode.')
    );
    $('admLlManualBtn')?.addEventListener('click', () =>
      updateLlExamService({ is_enabled: true, fulfillment_mode: 'manual' }, 'LL Exam switched to Manual Desk mode.')
    );
    $('admLlToggleBtn')?.addEventListener('click', () => {
      const currentlyEnabled = state.llExamCfg ? state.llExamCfg.ll_exam_enabled !== false : true;
      updateLlExamService(
        { is_enabled: !currentlyEnabled },
        currentlyEnabled ? 'LL Exam service paused (turned off).' : 'LL Exam service re-enabled.'
      );
    });

    $('admSettingsForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const banner = $('admSettingsBanner');
      banner.hidden = true;
      const btn = $('admSaveSettingsBtn');
      btn.disabled = true;
      try {
        await request('/api/admin/settings', {
          method: 'PATCH',
          body: {
            ll_exam_price_inr: Number($('setLlPrice').value),
            password_reset_price_inr: Number($('setResetPrice').value),
            min_wallet_topup_inr: Number($('setMinTopup').value),
            upi_id: $('setUpiId').value.trim(),
            upi_payee_name: $('setUpiName').value.trim(),
          },
        });
        banner.className = 'banner banner-success';
        banner.textContent = 'Settings saved. New orders will use these values immediately.';
        banner.hidden = false;
        await refreshAll();
      } catch (err) {
        banner.className = 'banner banner-danger';
        banner.textContent = err.message;
        banner.hidden = false;
      } finally {
        btn.disabled = false;
      }
    });

    try {
      const me = await request('/api/auth/me');
      if (me.data?.authenticated && me.data.user.role === 'admin') {
        setCsrfToken(me.data.csrf_token);
        state.user = me.data.user;
        showApp();
        await refreshAll();
      } else {
        showGate();
      }
    } catch {
      showGate();
    }
  });
})();
