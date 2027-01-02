/* SarathiDesk User Portal Controller (CSP-safe, zero innerHTML) */
(function () {
  const { request, setCsrfToken, toast } = window.SDApi;
  const {
    el,
    clear,
    formatInr,
    formatIst,
    statusBadge,
    renderLiveProgress,
    classifyRemark,
    renderRemarkBox,
    renderEmptyState,
    renderInputChips,
    renderSkeletonRows,
    openModal,
    closeModal,
    setFieldError,
    enableMobileCards,
    sliceForPreview,
    renderViewAllFooter,
  } = window.SDUi;

  const state = {
    config: null,
    user: null,
    walletBalance: 0,
    topups: [],
    transactions: [],
    orders: [],
    allOrders: [],
    allServiceOrders: [],
    allOrdersCombined: [],
    resets: [],
    compressedPhotoDataUri: null,
    qrPollTimer: null,
    qrStopCountdown: null,
    qrActive: false,
    ordersRefreshTimer: null,
    ordersAbortController: null,
    seenNotifIds: new Set(),
    knownNotifIds: null,
    notifLoadedOrders: false,
    notifLoadedWallet: false,
    sessions: [],
    expandedLists: {
      orders: false,
      resets: false,
      topups: false,
      walletTx: false,
      sessions: false,
    },
  };

  function $(id) {
    return document.getElementById(id);
  }

  function setBanner(id, message, variant = 'danger') {
    const node = $(id);
    if (!node) return;
    if (!message) {
      node.hidden = true;
      node.textContent = '';
      return;
    }
    node.className = `banner banner-${variant}`;
    node.textContent = message;
    node.hidden = false;
  }

  function bindTabGroup(pairs, onSwitch) {
    pairs.forEach(({ tabId, panelId, key }) => {
      const btn = $(tabId);
      if (!btn) return;
      btn.addEventListener('click', () => {
        pairs.forEach((p) => {
          const active = p.key === key;
          const tEl = $(p.tabId);
          const pEl = $(p.panelId);
          if (tEl) tEl.setAttribute('aria-selected', String(active));
          if (pEl) pEl.hidden = !active;
        });
        if (typeof onSwitch === 'function') onSwitch(key);
      });
    });
  }

  const DASH_TAB_MAP = {
    orders: ['dashTabOrders', 'dashPanelOrders'],
    new: ['dashTabNew', 'dashPanelNew'],
    wallet: ['dashTabWallet', 'dashPanelWallet'],
    svchistory: ['dashTabServiceHistory', 'dashPanelServiceHistory'],
    resets: ['dashTabResets', 'dashPanelResets'],
    security: ['dashTabSecurity', 'dashPanelSecurity'],
  };

  function setHomeSectionsHidden(hidden) {
    for (const id of ['appStatusSection', 'featuredServicesSection', 'recentOrdersSection']) {
      const sec = $(id);
      if (sec) sec.hidden = Boolean(hidden);
    }
  }

  function hideDashWorkspace() {
    setHomeSectionsHidden(false);
    const bar = $('dashTabsBar');
    if (bar) bar.hidden = true;
    for (const [tid, pid] of Object.values(DASH_TAB_MAP)) {
      const t = $(tid);
      const p = $(pid);
      if (t) t.setAttribute('aria-selected', 'false');
      if (p) p.hidden = true;
    }
  }

  function activateDashTab(key) {
    setHomeSectionsHidden(key === 'wallet');
    const bar = $('dashTabsBar');
    if (bar) bar.hidden = false;
    for (const [k, [tid, pid]] of Object.entries(DASH_TAB_MAP)) {
      const active = k === key;
      const tEl = $(tid);
      const pEl = $(pid);
      if (tEl) tEl.setAttribute('aria-selected', String(active));
      if (pEl) pEl.hidden = !active;
    }
    if (key === 'wallet') loadWallet();
    if (key === 'svchistory' && window.SDCatalog) window.SDCatalog.loadServiceOrders();
    if (key === 'security') loadSessions();
  }

  function stopQrLoginLoop() {
    state.qrActive = false;
    if (state.qrPollTimer) {
      clearInterval(state.qrPollTimer);
      state.qrPollTimer = null;
    }
    if (typeof state.qrStopCountdown === 'function') {
      state.qrStopCountdown();
      state.qrStopCountdown = null;
    }
  }

  async function startQrChallenge() {
    stopQrLoginLoop();
    state.qrActive = true;
    const img = $('qrLoginImg');
    const skel = $('qrLoginSkeleton');
    const openLink = $('qrOpenLink');
    img.hidden = true;
    skel.hidden = false;
    openLink.hidden = true;
    $('qrMatchCode').textContent = '----';
    setBanner('qrLoginStatusBanner', 'Generating secured one-time QR challenge…', 'info');

    try {
      const res = await request('/api/auth/qr/challenge', { method: 'POST' });
      if (!state.qrActive) return;
      const d = res.data;
      img.src = d.qr_data_url;
      img.hidden = false;
      skel.hidden = true;
      $('qrMatchCode').textContent = d.match_code;
      openLink.href = d.approve_url;
      openLink.hidden = false;
      setBanner(
        'qrLoginStatusBanner',
        'Waiting for approval from your signed-in phone or trusted tab.',
        'info'
      );

      state.qrStopCountdown = window.SDMotion.startCountdown({
        expiresAtMs: Date.parse(d.expires_at),
        totalMs: d.ttl_sec * 1000,
        barEl: $('qrProgressFill'),
        labelEl: $('qrCountdownLabel'),
        onExpire: () => {
          if (state.qrActive && !state.user) startQrChallenge();
        },
      });

      state.qrPollTimer = setInterval(async () => {
        if (!state.qrActive || state.user) {
          stopQrLoginLoop();
          return;
        }
        try {
          const poll = await request('/api/auth/qr/status');
          const st = poll.data?.state;
          if (st === 'SCANNED') {
            setBanner(
              'qrLoginStatusBanner',
              `QR scanned! Confirm code ${d.match_code} on your phone to finish sign-in.`,
              'warn'
            );
          } else if (st === 'DENIED') {
            setBanner('qrLoginStatusBanner', 'Login was denied on the other device. Click Refresh QR to try again.', 'danger');
            stopQrLoginLoop();
          } else if (st === 'EXPIRED') {
            startQrChallenge();
          } else if (st === 'AUTHENTICATED') {
            stopQrLoginLoop();
            setCsrfToken(poll.data.csrf_token);
            state.user = poll.data.user;
            toast('Signed in via secured QR code.', 'success');
            renderView();
          }
        } catch {
          // Keep polling quietly unless user switches away or expires.
        }
      }, 2000);
    } catch (err) {
      skel.hidden = true;
      setBanner('qrLoginStatusBanner', err.message || 'Unable to generate QR login code.', 'danger');
    }
  }

  function populateStatesDropdown() {
    const select = $('llState');
    const regSelect = $('regState');
    const states = state.config?.states || ['Uttar Pradesh'];
    if (select) {
      clear(select);
      const placeholder = el('option', { value: '', text: 'Select state' });
      placeholder.selected = true;
      select.appendChild(placeholder);
      for (const s of states) {
        select.appendChild(el('option', { value: s, text: s }));
      }
    }
    if (regSelect) {
      clear(regSelect);
      regSelect.appendChild(el('option', { value: '', text: 'Select state' }));
      for (const s of states) {
        regSelect.appendChild(el('option', { value: s, text: s }));
      }
    }
  }

  function applyConfigUi() {
    const cfg = state.config;
    if (!cfg) return;
    const feeStr = formatInr(cfg.ll_exam_price_inr);
    const resetStr = formatInr(cfg.password_reset_price_inr);
    const minTopup = Number(cfg.min_wallet_topup_inr ?? 500);
    const minTopupStr = formatInr(minTopup);
    const heroPrice = $('heroPriceAmount');
    if (heroPrice) heroPrice.textContent = feeStr;
    $('kpiExamPrice').textContent = feeStr;
    $('kpiResetPrice').textContent = resetStr;
    $('kpiMinTopup').textContent = minTopupStr;
    $('walletMinLabel').textContent = minTopupStr;
    $('walletMinHint').textContent = minTopupStr;
    $('walletCardMin').textContent = minTopupStr;
    $('walletAmountInput').min = String(minTopup);
    $('walletAmountInput').value = String(minTopup);
    if (cfg.upi_id) {
      $('walletUpiBadge').textContent = cfg.upi_id;
      $('walletCardUpi').textContent = cfg.upi_id;
    }
    if (cfg.upi_payee_name) {
      $('walletCardPayee').textContent = cfg.upi_payee_name;
    }
    $('formFeeLabel').textContent = feeStr;
    $('formFeeBadge').textContent = feeStr;
    $('formFeeSummary').textContent = feeStr;
    const newOrderBtn = $('newOrderSubmitBtn');
    const llEnabled = cfg.ll_exam_enabled !== false;
    if (newOrderBtn) {
      if (!llEnabled) {
        newOrderBtn.disabled = true;
        newOrderBtn.textContent = 'Service Temporarily Paused';
        setBanner(
          'newOrderBanner',
          cfg.ll_exam_admin_disabled
            ? 'LL Exam Pass service is temporarily paused by the administrator. Please check back soon.'
            : 'LL Exam Pass service is temporarily unavailable right now. Please try again shortly.',
          'danger'
        );
      } else {
        newOrderBtn.disabled = false;
        newOrderBtn.textContent = `Pay ${feeStr} & Submit`;
        setBanner('newOrderBanner', '');
      }
    }

    const isLive = cfg.primeapi_mode === 'live';
    const sandboxNotice = $('sandboxNoticeBanner');
    if (sandboxNotice) sandboxNotice.hidden = isLive;

    populateStatesDropdown();
  }

  function updateWalletDisplays(balanceInr) {
    if (typeof balanceInr === 'number' && Number.isFinite(balanceInr)) {
      state.walletBalance = balanceInr;
    }
    const animate = window.SDMotion && window.SDMotion.animateNumber;
    const val = state.walletBalance;
    const targets = [
      $('headerWalletBalance'),
      $('kpiWalletBalance'),
      $('walletCardBalance'),
      $('heroWalletBalance'),
    ];
    for (const node of targets) {
      if (!node) continue;
      if (animate) animate(node, val, { formatter: formatInr, durationMs: 300 });
      else node.textContent = formatInr(val);
    }
  }

  function computeInitials(name) {
    const parts = String(name || 'U').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return 'U';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }

  function setBottomNavActive(key) {
    document.querySelectorAll('[data-bnav]').forEach((btn) => {
      if (btn.getAttribute('data-bnav') === key) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
    document.querySelectorAll('[data-dnav]').forEach((btn) => {
      if (btn.getAttribute('data-dnav') === key) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
  }

  function navigateToSection(target, { scroll = true } = {}) {
    setBottomNavActive(target);
    if (target === 'home') {
      hideDashWorkspace();
      if (scroll) window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (target === 'services') {
      const sec = $('featuredServicesSection') || $('serviceCategoriesSection');
      if (scroll && sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (target === 'new') {
      activateDashTab('new');
      if (scroll) $('dashPanelNew').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (target === 'orders') {
      activateDashTab('orders');
      if (scroll) $('dashPanelOrders').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (target === 'svchistory') {
      activateDashTab('svchistory');
      if (scroll) $('dashPanelServiceHistory').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (target === 'wallet') {
      activateDashTab('wallet');
      if (scroll) $('dashPanelWallet').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (target === 'security') {
      activateDashTab('security');
      if (scroll) $('dashPanelSecurity').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function renderRecentOrdersFeed() {
    const feed = $('recentOrdersFeed');
    if (!feed) return;
    clear(feed);
    const sourceOrders = state.allOrdersCombined.length ? state.allOrdersCombined : state.orders;
    const items = sourceOrders.slice(0, 5);
    if (!items.length) {
      feed.appendChild(
        el(
          'div',
          { class: 'empty-state', style: 'padding:28px 16px;' },
          el('div', { class: 'empty-title', text: 'No orders yet' }),
          el('button', {
            type: 'button',
            class: 'btn btn-primary btn-sm',
            text: 'Create First Order',
            onClick: () => {
              activateDashTab('new');
              $('dashPanelNew').scrollIntoView({ behavior: 'smooth', block: 'start' });
            },
          })
        )
      );
      return;
    }

    for (const o of items) {
      const isSvc = o._kind === 'svc' || (!o.order_status && Boolean(o.status) && Boolean(o.service_slug));
      const dt = new Date(o.updated_at || o.created_at);
      const okDate = !Number.isNaN(dt.getTime());
      const month = okDate ? dt.toLocaleString('en-IN', { month: 'short', timeZone: 'Asia/Kolkata' }).toUpperCase() : 'ORD';
      const day = okDate ? dt.toLocaleString('en-IN', { day: '2-digit', timeZone: 'Asia/Kolkata' }) : '—';
      const wk = okDate ? dt.toLocaleString('en-IN', { weekday: 'short', timeZone: 'Asia/Kolkata' }) : '';

      if (isSvc) {
        const st = o.status;
        const chipCls =
          st === 'SUCCESS'
            ? 'date-chip date-chip-green'
            : st === 'PENDING' || st === 'SUBMITTING'
              ? 'date-chip date-chip-amber'
              : 'date-chip';
        const isChallan = o.service_slug === 'traffic-rto-challan';
        const isChallanUnpaid = isChallan && !o.paid;
        const amtText = isChallan && o.challan_stage === 'AWAITING_QUOTE'
          ? 'Pending Quote'
          : formatInr(o.total_amount_inr ?? o.price_charged_inr ?? 0);
        const sideActions = el('div', { class: 'row', style: 'gap:6px;justify-content:flex-end;' });
        if (o.has_file && !isChallanUnpaid && (!isChallan || o.file_mime === 'application/pdf')) {
          sideActions.appendChild(
            el('a', {
              class: 'btn btn-primary btn-sm',
              href: `/api/services/orders/${o.id}/file?download=1`,
              download: `${o.order_code}${o.file_mime === 'application/pdf' ? '.pdf' : ''}`,
              text: o.file_mime === 'application/pdf' ? 'Download PDF' : 'Download',
            })
          );
        }
        sideActions.appendChild(
          el('a', {
            class: 'btn btn-ghost btn-sm',
            href: `/services/${encodeURIComponent(o.service_slug)}`,
            text: 'Open',
          })
        );
        feed.appendChild(
          el(
            'div',
            { class: 'feed-row' },
            el(
              'div',
              { class: chipCls, 'aria-hidden': 'true' },
              el('span', { class: 'date-chip-month', text: month }),
              el('span', { class: 'date-chip-day', text: day }),
              el('span', { class: 'date-chip-wk', text: wk })
            ),
            el(
              'div',
              { class: 'feed-main' },
              el(
                'div',
                { class: 'feed-title' },
                el('span', { class: 'mono', text: o.order_code }),
                el('span', { text: ` · ${o.service_name || 'Service Order'}` })
              ),
              el('div', { class: 'feed-meta tabular', text: amtText }),
              o.request_summary ? renderInputChips(o.request_summary) : null,
              st === 'PROCESSING'
                ? renderLiveProgress({ label: 'Processing live…', compact: true })
                : null
            ),
            el('div', { class: 'feed-side' }, statusBadge(st), sideActions)
          )
        );
        continue;
      }

      const chipCls =
        o.order_status === 'COMPLETED'
          ? 'date-chip date-chip-green'
          : o.order_status === 'AWAITING_PAYMENT' || o.order_status === 'PENDING'
            ? 'date-chip date-chip-amber'
            : 'date-chip';

      const sideActions = el('div', { class: 'row', style: 'gap:6px;justify-content:flex-end;' });
      if ((o.order_status === 'COMPLETED' || o.order_status === 'REJECTED') && o.screenshot_available) {
        sideActions.appendChild(
          el('a', {
            class: o.order_status === 'REJECTED' ? 'btn btn-secondary btn-sm' : 'btn btn-primary btn-sm',
            href: `/api/orders/${o.id}/screenshot?download=1`,
            download: `${o.order_code}-screenshot`,
            text: o.order_status === 'REJECTED' ? 'Download Status Card' : 'Download Screenshot',
          })
        );
      }
      sideActions.appendChild(
        el('button', {
          type: 'button',
          class: 'btn btn-ghost btn-sm',
          text: o.order_status === 'AWAITING_PAYMENT' ? 'Pay from Wallet' : 'Details',
          onClick: () =>
            o.order_status === 'AWAITING_PAYMENT'
              ? openLegacyOrderWalletFlow(o)
              : openOrderDetailsModal(o),
        })
      );

      feed.appendChild(
        el(
          'div',
          { class: 'feed-row' },
          el(
            'div',
            { class: chipCls, 'aria-hidden': 'true' },
            el('span', { class: 'date-chip-month', text: month }),
            el('span', { class: 'date-chip-day', text: day }),
            el('span', { class: 'date-chip-wk', text: wk })
          ),
          el(
            'div',
            { class: 'feed-main' },
            el('div', { class: 'feed-title mono', text: `${o.order_code} · ${o.application_id}` }),
            el('div', { class: 'feed-meta tabular', text: `${o.state} • ${formatInr(o.price_charged_inr)}${o.utr ? ` • UTR ${o.utr}` : ''}` }),
            o.order_status === 'PROCESSING'
              ? renderLiveProgress({ label: 'Processing live…', compact: true })
              : null
          ),
          el('div', { class: 'feed-side' }, statusBadge(o.order_status), sideActions)
        )
      );
    }

    feed.appendChild(
      el(
        'div',
        { class: 'feed-footer' },
        el('button', {
          type: 'button',
          class: 'section-link',
          text: sourceOrders.length > 5 ? `View All Orders (${sourceOrders.length})` : 'View All Orders',
          onClick: () => {
            state.expandedLists.orders = true;
            $('orderStatusFilter').value = '';
            $('orderSearchInput').value = '';
            syncOrderFilterUI('');
            applyOrdersFilter();
            activateDashTab('orders');
            setBottomNavActive('orders');
            $('dashPanelOrders').scrollIntoView({ behavior: 'smooth', block: 'start' });
          },
        })
      )
    );
  }

  function renderView(opts) {
    $('bootLoading').hidden = true;
    const authed = Boolean(state.user);
    $('authSection').hidden = authed;
    const pubCat = $('publicCatalogSection');
    if (pubCat) pubCat.hidden = authed;
    $('dashboardSection').hidden = !authed;
    $('headerLogoutBtn').hidden = !authed;
    $('headerWalletPill').hidden = !authed;
    const bnav = $('mobileBottomNav');
    if (bnav) bnav.hidden = !authed;
    const dnav = $('desktopNavbar');
    if (dnav) dnav.hidden = !authed;
    const drawerBtn = $('navDrawerToggle');
    if (drawerBtn) drawerBtn.hidden = !authed;
    const hdrServicesBtn = $('headerServicesBtn');
    if (hdrServicesBtn) hdrServicesBtn.hidden = !authed;
    const mainEl = document.querySelector('main.main-content');
    if (mainEl) mainEl.classList.toggle('has-bottom-nav', authed);
    const isAdmin = authed && state.user.role === 'admin';
    const existingAdminLink = $('adminNavLink');
    if (isAdmin && !existingAdminLink) {
      const logoutBtn = $('headerLogoutBtn');
      const link = el('a', {
        id: 'adminNavLink',
        class: 'btn btn-secondary btn-sm',
        href: '/admin',
        text: 'Admin Console',
      });
      if (logoutBtn && logoutBtn.parentNode) logoutBtn.parentNode.insertBefore(link, logoutBtn);
    } else if (!isAdmin && existingAdminLink) {
      existingAdminLink.remove();
    }

    if (state.ordersRefreshTimer) {
      clearInterval(state.ordersRefreshTimer);
      state.ordersRefreshTimer = null;
    }

    if (window.SDServicesNav) window.SDServicesNav.setUser(state.user);
    // Refresh /api/config on login/logout transitions (skip redundant fetch during initial boot).
    if (!opts?.isBoot) {
      request('/api/config')
        .then((res) => {
          state.config = res.data;
          applyConfigUi();
        })
        .catch(() => {});
    }
    if (!authed) {
      updateWalletDisplays(0);
      return;
    }

    stopQrLoginLoop();
    loadSeenNotifications();
    $('userGreetingName').textContent = state.user.name;
    const avatar = $('heroAvatarBtn');
    if (avatar) avatar.textContent = computeInitials(state.user.name);
    updateWalletDisplays(Number(state.user.wallet_balance_inr || 0));
    renderProfile();
    loadOrders(true);
    loadWallet();

    if (window.SDCatalog && !opts?.isBoot) {
      window.SDCatalog.loadServiceOrders();
      window.SDCatalog.refreshPrices();
    }

    if (window.SDMotion) window.SDMotion.refreshReveals();
    loadStatusSummary();

    const urlTab = new URLSearchParams(window.location.search).get('tab');
    if (urlTab && ['orders', 'new', 'wallet', 'svchistory', 'services', 'security'].includes(urlTab)) {
      const skipScroll = Boolean(
        window.SDMotion && typeof window.SDMotion.isRestoringScroll === 'function' && window.SDMotion.isRestoringScroll()
      );
      window.setTimeout(() => navigateToSection(urlTab, { scroll: !skipScroll }), skipScroll ? 0 : 180);
    } else {
      hideDashWorkspace();
    }

    // Live UI refresh every 15s (plus visibilitychange) to pick up admin approvals / background status polls.
    const liveRefreshDashboard = () => {
      if (state.user && !document.hidden) {
        loadOrders(false);
        loadWallet();
        loadStatusSummary();
        if (window.SDCatalog) window.SDCatalog.loadServiceOrders();
      }
    };
    state.ordersRefreshTimer = setInterval(liveRefreshDashboard, 15000);
    if (!state.visListenerBound) {
      state.visListenerBound = true;
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && state.user) liveRefreshDashboard();
      });
    }
  }

  function renderProfile() {
    const kv = $('profileKvList');
    clear(kv);
    const rows = [
      ['Full Name', state.user.name],
      ['Email', state.user.email],
      ['Mobile', state.user.phone],
      ...(state.user.state ? [['State', state.user.state]] : []),
      ...(state.user.city ? [['City', state.user.city]] : []),
      ['Role', state.user.role.toUpperCase()],
      ['Member Since', formatIst(state.user.created_at)],
    ];
    for (const [k, v] of rows) {
      kv.appendChild(el('span', { class: 'kv-key', text: k }));
      kv.appendChild(el('span', { class: 'kv-val mono', text: v }));
    }
  }

  /**
   * Matches any order (LL Exam or catalog service) against a bucket key or exact status in O(1).
   * Shared between client-side instant filter and empty-state messaging.
   */
  function matchesOrderBucket(order, filterVal) {
    const f = String(filterVal || '').trim().toUpperCase();
    if (!f) return true;
    const isSvc = order && order._kind === 'svc';
    const st = String(isSvc ? order.status : order?.order_status || '').toUpperCase();
    if (isSvc) {
      if (f === 'GROUP_PENDING') return st === 'SUBMITTING' || st === 'PENDING';
      if (f === 'GROUP_PROCESSING') return st === 'PROCESSING';
      if (f === 'GROUP_APPROVED') return st === 'SUCCESS';
      if (f === 'GROUP_REJECTED') return st === 'FAILED' || st === 'REFUNDED';
      if (f === 'COMPLETED') return st === 'SUCCESS';
      if (f === 'REJECTED') return st === 'FAILED' || st === 'REFUNDED';
      return st === f;
    }
    if (f === 'GROUP_PENDING') return st === 'AWAITING_PAYMENT' || st === 'PAYMENT_SUBMITTED' || st === 'SUBMITTING' || st === 'PENDING';
    if (f === 'GROUP_PROCESSING') return st === 'PROCESSING';
    if (f === 'GROUP_APPROVED') return st === 'COMPLETED';
    if (f === 'GROUP_REJECTED') return st === 'REJECTED' || st === 'PAYMENT_REJECTED' || st === 'CANCELLED' || st === 'SUBMISSION_FAILED';
    return st === f;
  }

  function matchesOrderQuery(order, rawQuery) {
    const q = String(rawQuery || '').trim().toLowerCase();
    if (!q) return true;
    return [
      order?.order_code,
      order?.service_name,
      order?.service_slug,
      order?.request_summary,
      order?.challan_state,
      order?.application_id,
      order?.dob,
      order?.utr,
      order?.primeapi_order_id,
    ].some((v) => v !== null && v !== undefined && String(v).toLowerCase().includes(q));
  }

  function applyOrdersFilter() {
    const st = $('orderStatusFilter')?.value || '';
    const q = $('orderSearchInput')?.value || '';
    state.orders = state.allOrdersCombined.filter((o) => matchesOrderBucket(o, st) && matchesOrderQuery(o, q));
    renderOrdersTable();
  }

  async function loadOrders(showSkeleton) {
    const container = $('ordersTableContainer');
    if (showSkeleton) {
      clear(container);
      const wrap = el('div', { class: 'table-wrap' });
      const tbl = el('table');
      tbl.appendChild(
        el('thead', {}, el('tr', {}, ['Order Code', 'Service & Details', 'Payment', 'Status', 'Updated (IST)', 'Actions'].map((h) => el('th', { text: h }))))
      );
      tbl.appendChild(renderSkeletonRows(6, 3));
      wrap.appendChild(tbl);
      container.appendChild(wrap);
    }

    if (state.ordersAbortController) {
      state.ordersAbortController.abort();
    }
    const controller = new AbortController();
    state.ordersAbortController = controller;

    try {
      // Fetch both LL Exam orders and all catalog service orders in parallel so My Orders
      // genuinely tracks every service in one unified, synchronously filtered list.
      const [llSettled, svcSettled] = await Promise.allSettled([
        request('/api/orders', { signal: controller.signal }),
        request('/api/services/orders', { signal: controller.signal }),
      ]);
      if (state.ordersAbortController !== controller) return;
      if (llSettled.status === 'rejected' && llSettled.reason?.name === 'AbortError') return;
      if (llSettled.status === 'rejected' && svcSettled.status === 'rejected') {
        throw llSettled.reason || svcSettled.reason;
      }
      if (llSettled.status === 'fulfilled') {
        state.allOrders = llSettled.value?.data?.orders || [];
        state.resets = llSettled.value?.data?.password_resets || [];
      }
      if (svcSettled.status === 'fulfilled') {
        state.allServiceOrders = svcSettled.value?.data?.orders || [];
      }
      const combined = [
        ...state.allOrders.map((o) => ({ ...o, _kind: 'll', _ts: Date.parse(o.updated_at || o.created_at || 0) || 0 })),
        ...state.allServiceOrders.map((o) => ({ ...o, _kind: 'svc', _ts: Date.parse(o.updated_at || o.created_at || 0) || 0 })),
      ];
      combined.sort((a, b) => b._ts - a._ts);
      state.allOrdersCombined = combined;
      applyOrdersFilter();
      renderResetsTable();
      updateKpis();
    } catch (err) {
      if (err?.name === 'AbortError') return;
      toast(err.message || 'Could not load orders.', 'danger');
    }
  }

  function updateKpis() {
    const orders = state.allOrders;
    const totalAll = state.allOrdersCombined.length;
    const animate = window.SDMotion && window.SDMotion.animateNumber;
    const setInt = (node, val) => {
      if (!node) return;
      if (animate) animate(node, val, { formatter: (v) => String(Math.round(v)), durationMs: 280 });
      else node.textContent = String(val);
    };
    setInt($('kpiTotalOrders'), totalAll);
    $('ordersTabCount').textContent = String(totalAll);
    $('resetsTabCount').textContent = String(state.resets.length);
    const activeLl = orders.filter((o) =>
      ['AWAITING_PAYMENT', 'PAYMENT_SUBMITTED', 'SUBMITTING', 'PENDING', 'PROCESSING'].includes(o.order_status)
    ).length;
    const activeSvc = state.allServiceOrders.filter((o) =>
      ['SUBMITTING', 'PENDING', 'PROCESSING'].includes(o.status)
    ).length;
    const activeCnt = activeLl + activeSvc;
    setInt($('kpiActiveOrders'), activeCnt);
    const doneLl = orders.filter((o) => o.order_status === 'COMPLETED').length;
    const doneSvc = state.allServiceOrders.filter((o) => o.status === 'SUCCESS').length;
    setInt($('kpiCompletedOrders'), doneLl + doneSvc);

    const qaOrdersBadge = $('qaOrdersBadge');
    if (qaOrdersBadge) {
      qaOrdersBadge.textContent = String(totalAll);
      qaOrdersBadge.hidden = totalAll === 0;
    }
    const navOrdersCount = $('navOrdersCount');
    if (navOrdersCount) {
      navOrdersCount.textContent = totalAll > 99 ? '99+' : String(totalAll);
      navOrdersCount.hidden = totalAll === 0;
    }
    const bellCount = $('heroBellCount');
    if (bellCount) {
      updateNotifications({ source: 'orders' });
    }
    renderRecentOrdersFeed();
    if (window.SDMotion) {
      window.SDMotion.staggerChildren($('recentOrdersFeed'), '.feed-row');
    }
  }

  async function loadStatusSummary() {
    if (!state.user) return;
    try {
      const res = await request('/api/orders/summary');
      applyStatusSummary(res.data);
    } catch {
      // Quiet fallback.
    }
  }

  function syncOrderFilterUI(activeVal) {
    const val = activeVal !== undefined ? String(activeVal) : String($('orderStatusFilter')?.value || '');
    document.querySelectorAll('[data-order-filter-pill]').forEach((pill) => {
      const active = (pill.getAttribute('data-order-filter-pill') || '') === val;
      pill.classList.toggle('is-active', active);
      pill.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    document.querySelectorAll('[data-status-jump]').forEach((cardBtn) => {
      const active = (cardBtn.getAttribute('data-status-jump') || '') === val;
      cardBtn.classList.toggle('is-active', active);
      cardBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function applyStatusSummary(summary) {
    if (!summary) return;
    const animate = window.SDMotion && window.SDMotion.animateNumber;
    const setInt = (id, val) => {
      const node = $(id);
      if (!node) return;
      if (animate) animate(node, Number(val || 0), { formatter: (v) => String(Math.round(v)), durationMs: 280 });
      else node.textContent = String(Number(val || 0));
    };
    setInt('kpiPendingCount', summary.pending);
    setInt('kpiProcessingCount', summary.processing);
    setInt('kpiApprovedCount', summary.approved);
    setInt('kpiRejectedCount', summary.rejected);
    const combinedTotal = Number(summary.pending || 0) + Number(summary.processing || 0) + Number(summary.approved || 0) + Number(summary.rejected || 0);
    const setPlain = (id, v) => {
      const n = $(id);
      if (n) n.textContent = String(Number(v || 0));
    };
    setPlain('orderPillAll', combinedTotal);
    setPlain('orderPillPending', summary.pending);
    setPlain('orderPillProcessing', summary.processing);
    setPlain('orderPillApproved', summary.approved);
    setPlain('orderPillRejected', summary.rejected);
    const meta = $('statusSyncMeta');
    if (meta) {
      meta.textContent = summary.last_provider_sync_at
        ? `Synced from API provider: ${formatIst(summary.last_provider_sync_at)} · Live (15s)`
        : 'Live counts synced from API provider (LL orders + quick services) · Live (15s)';
    }
  }

  function notifStorageKey() {
    return state.user ? `sd_notif_seen_${state.user.id}` : null;
  }

  function loadSeenNotifications() {
    state.seenNotifIds = new Set();
    state.knownNotifIds = null;
    state.notifLoadedOrders = false;
    state.notifLoadedWallet = false;
    const key = notifStorageKey();
    if (!key) return;
    try {
      const raw = window.sessionStorage.getItem(key);
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) arr.slice(-200).forEach((id) => state.seenNotifIds.add(String(id)));
      }
    } catch {
      // Ignore storage access errors.
    }
  }

  function persistSeenNotifications() {
    const key = notifStorageKey();
    if (!key) return;
    try {
      const arr = Array.from(state.seenNotifIds).slice(-200);
      window.sessionStorage.setItem(key, JSON.stringify(arr));
    } catch {
      // Ignore storage quota/access errors.
    }
  }

  function buildNotifications() {
    const items = [];

    for (const o of state.allOrders || []) {
      const ts = o.updated_at || o.created_at;
      const baseMeta = `${o.order_code} • App ${o.application_id}`;
      let title = null;
      let tone = 'info';
      let onOpen = () => openOrderDetailsModal(o);

      if (o.order_status === 'AWAITING_PAYMENT') {
        title = `Payment pending: ${formatInr(o.price_charged_inr)} (pay from wallet)`;
        tone = 'warn';
        onOpen = () => openLegacyOrderWalletFlow(o);
      } else if (o.order_status === 'PAYMENT_SUBMITTED') {
        title = 'Order payment under review';
        tone = 'info';
      } else if (o.order_status === 'PAYMENT_REJECTED') {
        title = 'Order payment rejected — pay from wallet';
        tone = 'danger';
        onOpen = () => openLegacyOrderWalletFlow(o);
      } else if (o.order_status === 'PENDING' || o.order_status === 'PROCESSING') {
        title = o.order_status === 'PROCESSING' ? 'LL exam order is processing' : 'LL exam order queued';
        tone = 'info';
      } else if (o.order_status === 'COMPLETED') {
        title = 'LL exam completed — proof ready';
        tone = 'success';
      } else if (o.order_status === 'REJECTED') {
        title = o.user_refunded ? 'Order rejected & refunded' : 'Order rejected';
        tone = 'danger';
      } else if (o.order_status === 'SUBMISSION_FAILED') {
        title = 'Order submission delayed — admin notified';
        tone = 'warn';
      }

      if (title) {
        const cleanRemark = o.primeapi_remark && !classifyRemark(o.primeapi_remark, o.order_status).isPlaceholder
          ? o.primeapi_remark
          : null;
        items.push({
          id: `ord:${o.id}:${o.order_status}`,
          title,
          detail: o.payment_reject_reason || cleanRemark || baseMeta,
          ts,
          tone,
          onOpen,
        });
      }
    }

    for (const t of state.topups || []) {
      const ts = t.updated_at || t.payment_verified_at || t.created_at;
      let title = null;
      let tone = 'info';
      let onOpen = () => {
        activateDashTab('wallet');
        setBottomNavActive('wallet');
        $('dashPanelWallet').scrollIntoView({ behavior: 'smooth', block: 'start' });
      };

      if (t.payment_status === 'UNPAID') {
        title = `Wallet top-up awaiting payment (${formatInr(t.amount_inr)})`;
        tone = 'warn';
        onOpen = () => openTopupPaymentModal(t.id);
      } else if (t.payment_status === 'SUBMITTED') {
        title = `Top-up UTR under review (${formatInr(t.amount_inr)})`;
        tone = 'info';
      } else if (t.payment_status === 'VERIFIED') {
        title = `Wallet credited ${formatInr(t.amount_inr)}`;
        tone = 'success';
      } else if (t.payment_status === 'REJECTED') {
        title = `Wallet top-up rejected (${formatInr(t.amount_inr)})`;
        tone = 'danger';
      }

      if (title) {
        items.push({
          id: `top:${t.id}:${t.payment_status}`,
          title,
          detail: t.payment_reject_reason || `${t.topup_code}${t.utr ? ` • UTR ${t.utr}` : ''}`,
          ts,
          tone,
          onOpen,
        });
      }
    }

    for (const r of state.resets || []) {
      const ts = r.updated_at || r.created_at;
      let title = null;
      let tone = 'info';
      let onOpen = () => {
        activateDashTab('resets');
        $('dashPanelResets').scrollIntoView({ behavior: 'smooth', block: 'start' });
      };

      if (r.status === 'AWAITING_PAYMENT') {
        title = `Legacy reset pending (${formatInr(r.price_charged_inr)}) — add money in Wallet`;
        tone = 'warn';
        onOpen = () => {
          toast('Direct per-order UPI QR is disabled. Add money in Wallet — every order deducts from your wallet balance.', 'info', 5500);
          activateDashTab('wallet');
        };
      } else if (r.status === 'PAYMENT_SUBMITTED') {
        title = 'Password reset UTR under review';
        tone = 'info';
      } else if (r.status === 'SENT') {
        title = 'LL test password SMS sent';
        tone = 'success';
      } else if (r.status === 'PAYMENT_REJECTED' || r.status === 'REJECTED') {
        title = 'Password reset request rejected';
        tone = 'danger';
      }

      if (title) {
        items.push({
          id: `rst:${r.id}:${r.status}`,
          title,
          detail: `${r.reset_code} • ${r.order_code}`,
          ts,
          tone,
          onOpen,
        });
      }
    }

    items.sort((a, b) => (Date.parse(b.ts || 0) || 0) - (Date.parse(a.ts || 0) || 0));
    return items.slice(0, 30);
  }

  function updateNotifications({ source = null } = {}) {
    if (source === 'orders') state.notifLoadedOrders = true;
    if (source === 'wallet') state.notifLoadedWallet = true;

    const list = buildNotifications();
    const unread = list.filter((n) => !state.seenNotifIds.has(n.id)).length;

    const bellBtn = $('heroBellBtn');
    const bellCount = $('heroBellCount');
    if (bellCount) {
      bellCount.textContent = unread > 99 ? '99+' : String(unread);
      bellCount.hidden = unread === 0;
    }
    if (bellBtn) {
      const label = unread > 0 ? `Notifications, ${unread} unread` : 'Notifications';
      bellBtn.setAttribute('aria-label', label);
      bellBtn.setAttribute('title', label);
    }

    // Fire live toast only for transitions discovered AFTER both initial loads completed.
    if (state.notifLoadedOrders && state.notifLoadedWallet) {
      if (state.knownNotifIds === null) {
        state.knownNotifIds = new Set(list.map((n) => n.id));
      } else {
        for (const n of list) {
          if (!state.knownNotifIds.has(n.id)) {
            state.knownNotifIds.add(n.id);
            const tVariant = n.tone === 'warn' ? 'info' : n.tone;
            toast(n.title, tVariant, 5000);
          }
        }
      }
    }

    return { list, unread };
  }

  function openNotificationsModal() {
    const { list, unread } = updateNotifications();
    const headRow = el(
      'div',
      { class: 'row-between' },
      el('span', {
        class: `badge ${unread > 0 ? 'badge-info' : 'badge-success'}`,
        text: unread > 0 ? `${unread} unread` : 'All caught up',
      }),
      el(
        'div',
        { class: 'row' },
        el('button', {
          type: 'button',
          class: 'btn btn-ghost btn-sm',
          text: 'Refresh',
          onClick: async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            await Promise.all([loadOrders(false), loadWallet()]);
            openNotificationsModal();
          },
        }),
        unread > 0
          ? el('button', {
              type: 'button',
              class: 'btn btn-secondary btn-sm',
              text: 'Mark all read',
              onClick: () => {
                list.forEach((n) => state.seenNotifIds.add(n.id));
                persistSeenNotifications();
                updateNotifications();
                openNotificationsModal();
              },
            })
          : null
      )
    );

    const bodyNodes = [headRow];
    if (window.SDPush && window.SDPush.isSupported()) {
      const pushStatus = el('span', { class: 'muted', style: 'font-size:12.5px;', text: 'Checking push status…' });
      const pushToggleBtn = el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: 'Enable Push', disabled: true });
      const pushTestBtn = el('button', { type: 'button', class: 'btn btn-secondary btn-sm', text: 'Test', hidden: true });
      const refreshPushBar = async () => {
        const st = await window.SDPush.getState();
        pushToggleBtn.disabled = false;
        if (st.subscribed) {
          pushStatus.textContent = 'Push alerts active on this device.';
          pushToggleBtn.textContent = 'Disable';
          pushToggleBtn.className = 'btn btn-secondary btn-sm';
          pushTestBtn.hidden = false;
        } else if (st.permission === 'denied') {
          pushStatus.textContent = 'Blocked in browser settings. Enable site notifications to get updates.';
          pushToggleBtn.textContent = 'Blocked';
          pushToggleBtn.disabled = true;
          pushTestBtn.hidden = true;
        } else {
          pushStatus.textContent = 'Get instant OS notifications when your order completes or wallet updates.';
          pushToggleBtn.textContent = 'Enable Push';
          pushToggleBtn.className = 'btn btn-primary btn-sm';
          pushTestBtn.hidden = true;
        }
      };
      pushToggleBtn.addEventListener('click', async () => {
        pushToggleBtn.disabled = true;
        try {
          const cur = await window.SDPush.getState();
          if (cur.subscribed) {
            await window.SDPush.unsubscribe();
            toast('Push notifications disabled.', 'info', 3000);
          } else {
            await window.SDPush.subscribe();
            toast('Push notifications enabled!', 'success', 4000);
          }
        } catch (err) {
          toast(err.message || 'Could not update push settings.', 'danger', 5000);
        } finally {
          await refreshPushBar();
        }
      });
      pushTestBtn.addEventListener('click', async () => {
        pushTestBtn.disabled = true;
        try {
          const r = await window.SDPush.sendTest();
          toast(r.sent > 0 ? 'Test notification sent!' : 'Could not deliver test push.', r.sent > 0 ? 'success' : 'warn', 4000);
        } catch (err) {
          toast(err.message || 'Test push failed.', 'danger', 4500);
        } finally {
          pushTestBtn.disabled = false;
        }
      });
      bodyNodes.push(
        el(
          'div',
          { class: 'banner banner-info', style: 'justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin:0;' },
          pushStatus,
          el('div', { class: 'cell-actions' }, pushToggleBtn, pushTestBtn)
        )
      );
      refreshPushBar();
    }
    if (!list.length) {
      bodyNodes.push(
        renderEmptyState({
          iconPaths: ['M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9', 'M13.73 21a2 2 0 0 1-3.46 0'],
          title: 'No notifications yet',
          description: 'Updates for your orders, wallet credits, and password resets will appear here.',
          ctaLabel: 'Browse Services',
          onCta: () => {
            closeModal();
            window.location.href = '/services';
          },
        })
      );
    } else {
      const container = el('div', { class: 'notif-list', role: 'list' });
      for (const n of list) {
        const isUnread = !state.seenNotifIds.has(n.id);
        container.appendChild(
          el(
            'button',
            {
              type: 'button',
              class: `notif-item${isUnread ? ' is-unread' : ''}`,
              role: 'listitem',
              onClick: () => {
                state.seenNotifIds.add(n.id);
                persistSeenNotifications();
                updateNotifications();
                closeModal(true);
                n.onOpen();
              },
            },
            el('span', { class: `notif-dot notif-dot-${n.tone}`, 'aria-hidden': 'true' }),
            el(
              'span',
              { class: 'notif-body' },
              el('span', { class: 'notif-title', text: n.title }),
              el('span', { class: 'notif-detail', text: n.detail }),
              el('span', { class: 'notif-ts mono', text: formatIst(n.ts) })
            ),
            isUnread ? el('span', { class: 'notif-unread-pill', text: 'New' }) : null
          )
        );
      }
      bodyNodes.push(container);
    }

    openModal({
      title: 'Notifications',
      subtitle: 'Live updates for your orders, wallet top-ups, and resets.',
      bodyNodes,
      footerNodes: [
        el('button', { type: 'button', class: 'btn btn-secondary', text: 'Close', onClick: () => closeModal() }),
      ],
    });
  }

  function getOrderEmptyStateSpec(statusVal, searchVal) {
    const q = String(searchVal || '').trim();
    if (q) {
      return {
        tone: 'neutral',
        iconPaths: ['M11 3a8 8 0 1 0 0 16 8 8 0 0 0 0-16z', 'M21 21l-4.35-4.35'],
        title: 'No matching orders',
        description: `No orders matched "${q.slice(0, 60)}". Try a different order code, application number, or UTR.`,
        ctaLabel: 'Clear Search & Filters',
      };
    }
    const f = String(statusVal || '').trim().toUpperCase();
    const map = {
      GROUP_PENDING: {
        tone: 'pending',
        iconPaths: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 6v6l4 2'],
        title: 'No pending orders',
        description: 'All your orders have moved past the pending queue.',
      },
      PENDING: {
        tone: 'pending',
        iconPaths: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 6v6l4 2'],
        title: 'No pending orders',
        description: 'No orders are currently waiting in the queue.',
      },
      SUBMITTING: {
        tone: 'pending',
        iconPaths: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 6v6l4 2'],
        title: 'No pending orders',
        description: 'No orders are currently being submitted.',
      },
      AWAITING_PAYMENT: {
        tone: 'pending',
        iconPaths: ['M21 12V7H5a2 2 0 0 1 0-4h14v4', 'M3 5v14a2 2 0 0 0 2 2h16v-5'],
        title: 'No unpaid orders',
        description: 'Every order has already been paid from your wallet.',
      },
      PAYMENT_SUBMITTED: {
        tone: 'pending',
        iconPaths: ['M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z', 'M12 8v4M12 16h.01'],
        title: 'No pending approval',
        description: 'No order payments are waiting for admin verification right now.',
      },
      GROUP_PROCESSING: {
        tone: 'processing',
        iconPaths: ['M21 12a9 9 0 1 1-6.219-8.56', 'M12 8v4l2.5 1.5'],
        title: 'No processing orders',
        description: 'Nothing is currently in progress. Statuses refresh automatically every 15 seconds.',
      },
      PROCESSING: {
        tone: 'processing',
        iconPaths: ['M21 12a9 9 0 1 1-6.219-8.56', 'M12 8v4l2.5 1.5'],
        title: 'No processing orders',
        description: 'Nothing is currently in progress. Statuses refresh automatically every 15 seconds.',
      },
      GROUP_APPROVED: {
        tone: 'approved',
        iconPaths: ['M22 11.08V12a10 10 0 1 1-5.93-9.14', 'M22 4L12 14.01l-3-3'],
        title: 'No approved orders',
        description: 'Completed orders and downloadable documents will appear here.',
      },
      COMPLETED: {
        tone: 'approved',
        iconPaths: ['M22 11.08V12a10 10 0 1 1-5.93-9.14', 'M22 4L12 14.01l-3-3'],
        title: 'No completed orders',
        description: 'Completed orders and downloadable documents will appear here.',
      },
      GROUP_REJECTED: {
        tone: 'rejected',
        iconPaths: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M15 9l-6 6M9 9l6 6'],
        title: 'No rejected orders',
        description: 'None of your orders were rejected or refunded.',
      },
      REJECTED: {
        tone: 'rejected',
        iconPaths: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M15 9l-6 6M9 9l6 6'],
        title: 'No rejected orders',
        description: 'None of your orders are marked rejected.',
      },
      PAYMENT_REJECTED: {
        tone: 'rejected',
        iconPaths: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M15 9l-6 6M9 9l6 6'],
        title: 'No rejected payments',
        description: 'No order payments were rejected.',
      },
      CANCELLED: {
        tone: 'rejected',
        iconPaths: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M15 9l-6 6M9 9l6 6'],
        title: 'No cancelled orders',
        description: 'No orders have been cancelled.',
      },
      SUBMISSION_FAILED: {
        tone: 'rejected',
        iconPaths: ['M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z', 'M12 9v4M12 17h.01'],
        title: 'No failed submissions',
        description: 'No orders are stuck with a submission failure.',
      },
    };
    return map[f] || null;
  }

  function renderOrdersTable() {
    const container = $('ordersTableContainer');
    clear(container);
    if (!state.orders.length) {
      const statusVal = $('orderStatusFilter')?.value || '';
      const searchVal = $('orderSearchInput')?.value || '';
      const hasAnyOrders = state.allOrdersCombined.length > 0;
      const spec = hasAnyOrders || statusVal || searchVal.trim()
        ? getOrderEmptyStateSpec(statusVal, searchVal)
        : null;
      if (spec) {
        container.appendChild(
          renderEmptyState({
            iconPaths: spec.iconPaths,
            tone: spec.tone,
            title: spec.title,
            description: spec.description,
            ctaLabel: spec.ctaLabel || 'Show All Orders',
            ctaVariant: 'secondary',
            onCta: () => {
              $('orderStatusFilter').value = '';
              $('orderSearchInput').value = '';
              syncOrderFilterUI('');
              applyOrdersFilter();
            },
          })
        );
      } else {
        container.appendChild(
          renderEmptyState({
            iconPaths: ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z', 'M14 2v6h6', 'M9 15l2 2 4-4'],
            title: 'No orders yet',
            description: 'Place your first service order from your wallet and track live status updates here.',
            ctaLabel: 'Browse Services',
            onCta: () => {
              window.location.href = '/services';
            },
          })
        );
      }
      return;
    }

    const wrap = el('div', { class: 'table-wrap' });
    const table = el('table');
    table.appendChild(
      el(
        'thead',
        {},
        el(
          'tr',
          {},
          ['Order Code', 'Service & Details', 'Payment', 'Status', 'Updated (IST)', 'Actions'].map((h) =>
            el('th', { text: h })
          )
        )
      )
    );

    const tbody = el('tbody');
    const ordersPreview = sliceForPreview(state.orders, { expanded: state.expandedLists.orders, limit: 5 });
    for (const o of ordersPreview.visible) {
      if (o._kind === 'svc') {
        const isChallan = o.service_slug === 'traffic-rto-challan';
        const isChallanUnpaid = isChallan && !o.paid;
        const amtText = isChallan && o.challan_stage === 'AWAITING_QUOTE'
          ? 'Pending Quote'
          : formatInr(o.total_amount_inr ?? o.price_charged_inr ?? 0);
        const svcActions = el('div', { class: 'cell-actions' });
        if (o.has_file && !isChallanUnpaid && (!isChallan || o.file_mime === 'application/pdf')) {
          svcActions.appendChild(
            el('a', {
              class: 'btn btn-primary btn-sm',
              href: `/api/services/orders/${o.id}/file?download=1`,
              download: `${o.order_code}${o.file_mime === 'application/pdf' ? '.pdf' : ''}`,
              text: o.file_mime === 'application/pdf' ? 'Download PDF' : 'Download',
            })
          );
        }
        svcActions.appendChild(
          el('a', {
            class: 'btn btn-secondary btn-sm',
            href: `/services/${encodeURIComponent(o.service_slug)}`,
            text: 'Open',
          })
        );
        tbody.appendChild(
          el(
            'tr',
            {},
            el('td', {}, el('span', { class: 'mono', style: 'font-weight:600;', text: o.order_code })),
            el(
              'td',
              {},
              el(
                'div',
                { class: 'cell-stack' },
                el('span', { style: 'font-weight:600;', text: o.service_name || 'Service Order' }),
                o.request_summary ? renderInputChips(o.request_summary) : null
              )
            ),
            el('td', {}, el('span', { class: 'mono', style: 'font-weight:600;', text: amtText })),
            el('td', {}, statusBadge(o.status)),
            el('td', { class: 'mono cell-sub ts-cell', text: formatIst(o.updated_at || o.created_at) }),
            el('td', {}, svcActions)
          )
        );
        continue;
      }
      const actions = el('div', { class: 'cell-actions' });

      if (o.order_status === 'AWAITING_PAYMENT' || o.order_status === 'PAYMENT_REJECTED') {
        if (state.walletBalance >= Number(o.price_charged_inr)) {
          actions.appendChild(
            el('button', {
              type: 'button',
              class: 'btn btn-primary btn-sm',
              text: `Pay ${formatInr(o.price_charged_inr)} from Wallet`,
              onClick: () => payOrderFromWalletUi(o),
            })
          );
        } else {
          actions.appendChild(
            el('button', {
              type: 'button',
              class: 'btn btn-primary btn-sm',
              text: 'Add Money to Pay',
              onClick: () => {
                toast(`Add money (min ${formatInr(state.config?.min_wallet_topup_inr ?? 500)}) in Wallet to pay this order.`, 'info', 5000);
                activateDashTab('wallet');
              },
            })
          );
        }
      }

      if ((o.order_status === 'COMPLETED' || o.order_status === 'REJECTED') && o.screenshot_available) {
        actions.appendChild(
          el('button', {
            type: 'button',
            class: o.order_status === 'REJECTED' ? 'btn btn-secondary btn-sm' : 'btn btn-primary btn-sm',
            text: o.order_status === 'REJECTED' ? 'View Status Card' : 'View Screenshot',
            onClick: () => openScreenshotModal(o),
          })
        );
      }

      actions.appendChild(
        el('button', {
          type: 'button',
          class: 'btn btn-secondary btn-sm',
          text: 'Details',
          onClick: () => openOrderDetailsModal(o),
        })
      );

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
              el('span', { class: 'mono', style: 'font-weight:600;', text: o.order_code }),
              o.primeapi_order_id
                ? el('span', { class: 'cell-sub mono', text: o.primeapi_order_id })
                : null
            )
          ),
          el(
            'td',
            {},
            el(
              'div',
              { class: 'cell-stack' },
              el('span', { class: 'mono', text: o.application_id }),
              el('span', { class: 'cell-sub', text: `${o.state} • DOB ${o.dob} • Pass ${o.password || o.password_masked}` })
            )
          ),
          el(
            'td',
            {},
            el(
              'div',
              { class: 'cell-stack' },
              el('span', { class: 'mono', style: 'font-weight:600;', text: formatInr(o.price_charged_inr) }),
              o.utr
                ? el('span', { class: 'cell-sub mono', text: `UTR ${o.utr}` })
                : el('span', { class: 'cell-sub', text: o.payment_status })
            )
          ),
          el(
            'td',
            {},
            o.order_status === 'PROCESSING'
              ? el(
                  'div',
                  { class: 'stack', style: 'gap:6px;' },
                  statusBadge(o.order_status),
                  renderLiveProgress({ label: 'Auto-updating live', compact: true })
                )
              : statusBadge(o.order_status)
          ),
          el('td', { class: 'mono cell-sub ts-cell', text: formatIst(o.updated_at) }),
          el('td', {}, actions)
        )
      );
    }

    table.appendChild(tbody);
    wrap.appendChild(table);
    enableMobileCards(wrap);
    container.appendChild(wrap);
    const ordersFooter = ordersPreview.hasMore
      ? renderViewAllFooter({
          total: ordersPreview.total,
          visibleCount: ordersPreview.visible.length,
          expanded: state.expandedLists.orders,
          label: 'orders',
          scrollTarget: $('dashPanelOrders'),
          onToggle: (next) => {
            state.expandedLists.orders = next;
            renderOrdersTable();
          },
        })
      : null;
    if (ordersFooter) container.appendChild(ordersFooter);
  }

  function renderResetsTable() {
    const container = $('resetsTableContainer');
    clear(container);
    if (!state.resets.length) {
      container.appendChild(
        renderEmptyState({
          iconPaths: ['M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4'],
          title: 'No pending reset requests',
          tone: 'pending',
          description: 'No SMS password reset requests are pending right now.',
          ctaLabel: 'Go to My Orders',
          onCta: () => activateDashTab('orders'),
        })
      );
      return;
    }

    const wrap = el('div', { class: 'table-wrap' });
    const table = el('table');
    table.appendChild(
      el(
        'thead',
        {},
        el('tr', {}, ['Reset Code', 'Order / App', 'Amount / UTR', 'Status', 'Message', 'Actions'].map((h) => el('th', { text: h })))
      )
    );
    const tbody = el('tbody');
    const resetsPreview = sliceForPreview(state.resets, { expanded: state.expandedLists.resets, limit: 5 });
    for (const r of resetsPreview.visible) {
      const actions = el('div', { class: 'cell-actions' });
      if (r.status === 'AWAITING_PAYMENT' || r.status === 'PAYMENT_REJECTED') {
        actions.appendChild(
          el('button', {
            type: 'button',
            class: 'btn btn-secondary btn-sm',
            text: 'Add Money in Wallet',
            onClick: () => {
              toast('Direct per-order UPI QR is disabled. New password resets deduct directly from your wallet balance.', 'info', 5500);
              activateDashTab('wallet');
            },
          })
        );
      }
      tbody.appendChild(
        el(
          'tr',
          {},
          el('td', { class: 'mono', text: r.reset_code }),
          el(
            'td',
            {},
            el(
              'div',
              { class: 'cell-stack' },
              el('span', { class: 'mono', text: r.order_code || `#${r.order_id}` }),
              el('span', { class: 'cell-sub mono', text: r.application_id })
            )
          ),
          el(
            'td',
            {},
            el(
              'div',
              { class: 'cell-stack' },
              el('span', { class: 'mono', text: formatInr(r.price_charged_inr) }),
              el('span', { class: 'cell-sub mono', text: r.utr || 'No UTR yet' })
            )
          ),
          el('td', {}, statusBadge(r.status)),
          (() => {
            const noteText = r.primeapi_message || r.payment_reject_reason || r.last_error || '';
            if (!noteText) return el('td', { class: 'cell-sub', text: '—' });
            const meta = classifyRemark(noteText, r.status);
            return el(
              'td',
              {},
              el(
                'div',
                { class: 'cell-stack', style: 'gap:4px;max-width:280px;' },
                el('span', { class: `remark-box-tag is-${meta.tone}`, style: 'align-self:flex-start;', text: meta.tag }),
                el('span', { class: 'cell-sub', style: meta.isPlaceholder ? 'font-style:italic;' : 'color:var(--text-primary);', text: noteText })
              )
            );
          })(),
          el('td', {}, actions)
        )
      );
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    enableMobileCards(wrap);
    container.appendChild(wrap);
    const resetsFooter = resetsPreview.hasMore
      ? renderViewAllFooter({
          total: resetsPreview.total,
          visibleCount: resetsPreview.visible.length,
          expanded: state.expandedLists.resets,
          label: 'requests',
          scrollTarget: $('dashPanelResets'),
          onToggle: (next) => {
            state.expandedLists.resets = next;
            renderResetsTable();
          },
        })
      : null;
    if (resetsFooter) container.appendChild(resetsFooter);
  }

  async function payOrderFromWalletUi(order) {
    try {
      const res = await request(`/api/orders/${order.id}/pay-wallet`, { method: 'POST' });
      updateWalletDisplays(res.data.wallet_balance_inr);
      closeModal();
      toast(`Paid ${formatInr(order.price_charged_inr)} from wallet and submitted.`, 'success', 5500);
      loadOrders(false);
      loadWallet();
    } catch (err) {
      if (err.data && typeof err.data.wallet_balance_inr === 'number') {
        updateWalletDisplays(err.data.wallet_balance_inr);
      }
      toast(err.message, 'danger', 5500);
      loadOrders(false);
    }
  }

  async function loadWallet() {
    if (!state.user) return;
    try {
      const res = await request('/api/wallet');
      const d = res.data;
      updateWalletDisplays(Number(d.balance_inr || 0));
      const refundedVal = Number(d.total_refunded_inr || 0);
      if ($('walletCardCredited')) $('walletCardCredited').textContent = formatInr(Number(d.total_credited_inr || 0));
      if ($('walletCardDebited')) $('walletCardDebited').textContent = formatInr(Number(d.total_debited_inr || 0));
      if ($('walletCardRefunded')) $('walletCardRefunded').textContent = formatInr(refundedVal);
      if ($('kpiWalletRefunded')) $('kpiWalletRefunded').textContent = formatInr(refundedVal);
      state.topups = d.topups || [];
      state.transactions = d.transactions || [];
      if (d.min_topup_inr) {
        const minStr = formatInr(d.min_topup_inr);
        $('kpiMinTopup').textContent = minStr;
        $('walletMinLabel').textContent = minStr;
        $('walletMinHint').textContent = minStr;
        $('walletCardMin').textContent = minStr;
        $('walletAmountInput').min = String(d.min_topup_inr);
      }
      if (d.upi_id) {
        $('walletUpiBadge').textContent = d.upi_id;
        $('walletCardUpi').textContent = d.upi_id;
      }
      if (d.upi_payee_name) {
        $('walletCardPayee').textContent = d.upi_payee_name;
      }
      renderWalletTopups();
      renderWalletTransactions();
      updateNotifications({ source: 'wallet' });
    } catch {
      // Silent during background poll.
    }
  }

  function renderWalletTopups() {
    const container = $('walletTopupsContainer');
    clear(container);
    if (!state.topups.length) {
      container.appendChild(
        renderEmptyState({
          iconPaths: ['M21 12V7H5a2 2 0 0 1 0-4h14v4', 'M3 5v14a2 2 0 0 0 2 2h16v-5', 'M18 12a2 2 0 0 0 0 4h4v-4z'],
          title: 'No wallet top-ups yet',
          description: `Add at least ${formatInr(state.config?.min_wallet_topup_inr ?? 500)} using UPI QR for instant order checkout.`,
        })
      );
      return;
    }

    const wrap = el('div', { class: 'table-wrap' });
    const tbl = el('table');
    tbl.appendChild(
      el('thead', {}, el('tr', {}, ['Top-up Code', 'Amount', 'UTR Reference', 'Status', 'Created (IST)', 'Actions'].map((h) => el('th', { text: h }))))
    );
    const tbody = el('tbody');
    const topupsPreview = sliceForPreview(state.topups, { expanded: state.expandedLists.topups, limit: 5 });
    for (const t of topupsPreview.visible) {
      const actions = el('div', { class: 'cell-actions' });
      if (t.payment_status === 'UNPAID' || t.payment_status === 'REJECTED') {
        actions.appendChild(
          el('button', {
            type: 'button',
            class: 'btn btn-primary btn-sm',
            text: t.payment_status === 'REJECTED' ? 'Re-submit UTR' : 'Open QR / Submit UTR',
            onClick: () => openTopupPaymentModal(t.id),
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
          el('td', { class: 'mono', style: 'font-weight:600;', text: t.topup_code }),
          el('td', { class: 'mono', style: 'font-weight:600;', text: formatInr(t.amount_inr) }),
          el('td', {}, utrStack),
          el('td', {}, statusBadge(t.payment_status)),
          el('td', { class: 'mono cell-sub ts-cell', text: formatIst(t.created_at) }),
          el('td', {}, actions)
        )
      );
    }
    tbl.appendChild(tbody);
    wrap.appendChild(tbl);
    enableMobileCards(wrap);
    container.appendChild(wrap);
    const topupsFooter = topupsPreview.hasMore
      ? renderViewAllFooter({
          total: topupsPreview.total,
          visibleCount: topupsPreview.visible.length,
          expanded: state.expandedLists.topups,
          label: 'top-ups',
          scrollTarget: $('walletTopupsContainer'),
          onToggle: (next) => {
            state.expandedLists.topups = next;
            renderWalletTopups();
          },
        })
      : null;
    if (topupsFooter) container.appendChild(topupsFooter);
  }

  function renderWalletTransactions() {
    const container = $('walletTxContainer');
    clear(container);
    if (!state.transactions.length) {
      container.appendChild(
        renderEmptyState({
          iconPaths: ['M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6'],
          title: 'No ledger entries yet',
          description: 'Credits, order deductions, and refunds will appear here once your first top-up is verified.',
        })
      );
      return;
    }

    const wrap = el('div', { class: 'table-wrap' });
    const tbl = el('table');
    tbl.appendChild(
      el('thead', {}, el('tr', {}, ['Time (IST)', 'Type', 'Reference', 'Note', 'Amount', 'Balance After'].map((h) => el('th', { text: h }))))
    );
    const tbody = el('tbody');
    const txPreview = sliceForPreview(state.transactions, { expanded: state.expandedLists.walletTx, limit: 5 });
    for (const tx of txPreview.visible) {
      const isCredit = Number(tx.amount_inr) >= 0;
      const isRefund = tx.type === 'CREDIT_REFUND';
      const badgeCls = isRefund ? 'badge-info' : isCredit ? 'badge-success' : 'badge-warn';
      tbody.appendChild(
        el(
          'tr',
          {},
          el('td', { class: 'mono cell-sub ts-cell', text: formatIst(tx.created_at) }),
          el('td', {}, el('span', { class: `badge ${badgeCls}`, text: tx.type.replace(/_/g, ' ') })),
          el('td', { class: 'mono cell-sub', text: tx.ref_code || '—' }),
          el('td', { class: 'cell-sub', text: tx.note || '—' }),
          el('td', { class: `mono ${isCredit ? 'tx-credit' : 'tx-debit'}`, text: `${isCredit ? '+' : '-'}${formatInr(Math.abs(Number(tx.amount_inr)))}` }),
          el('td', { class: 'mono', text: formatInr(tx.balance_after_inr) })
        )
      );
    }
    tbl.appendChild(tbody);
    wrap.appendChild(tbl);
    enableMobileCards(wrap);
    container.appendChild(wrap);
    const txFooter = txPreview.hasMore
      ? renderViewAllFooter({
          total: txPreview.total,
          visibleCount: txPreview.visible.length,
          expanded: state.expandedLists.walletTx,
          label: 'transactions',
          scrollTarget: $('walletTxContainer'),
          onToggle: (next) => {
            state.expandedLists.walletTx = next;
            renderWalletTransactions();
          },
        })
      : null;
    if (txFooter) container.appendChild(txFooter);
  }

  async function openTopupPaymentModal(topupId) {
    try {
      const res = await request(`/api/wallet/topups/${topupId}/payment-qr`);
      showUpiQrModal({
        title: `Add ${formatInr(res.data.payment.amount_inr)} to Wallet`,
        subtitle: `Top-up ${res.data.topup.topup_code} • UPI ${res.data.payment.upi_id}`,
        payment: res.data.payment,
        rejectReason: res.data.topup.payment_reject_reason,
        submitUrl: `/api/wallet/topups/${topupId}/utr`,
        onSubmitted: () => {
          activateDashTab('wallet');
          loadWallet();
        },
      });
    } catch (err) {
      toast(err.message, 'danger');
    }
  }

  function openLegacyOrderWalletFlow(order) {
    if (state.walletBalance >= Number(order.price_charged_inr)) {
      payOrderFromWalletUi(order);
    } else {
      toast(`Insufficient wallet balance (${formatInr(state.walletBalance)}). Add money (min ${formatInr(state.config?.min_wallet_topup_inr ?? 500)}) in Wallet to pay ${order.order_code}.`, 'warn', 5500);
      activateDashTab('wallet');
    }
  }

  function showUpiQrModal({ title, subtitle, payment, rejectReason, submitUrl, walletOrder = null, onSubmitted = null }) {
    const utrInput = el('input', {
      id: 'modalUtrInput',
      class: 'input mono',
      type: 'text',
      maxlength: '22',
      placeholder: 'Enter 12-digit UTR / Ref No.',
      autocomplete: 'off',
    });
    const utrError = el('span', { class: 'field-error', hidden: true });
    const submitBtn = el('button', { type: 'submit', class: 'btn btn-primary btn-block', text: 'Submit UTR for Admin Verification' });

    const form = el(
      'form',
      {
        class: 'stack',
        onSubmit: async (e) => {
          e.preventDefault();
          utrError.hidden = true;
          const val = utrInput.value.trim().toUpperCase();
          if (!/^[A-Z0-9]{10,22}$/.test(val)) {
            utrError.textContent = 'Enter a valid UTR / transaction reference (10–22 letters or digits).';
            utrError.hidden = false;
            return;
          }
          submitBtn.disabled = true;
          try {
            await request(submitUrl, { method: 'POST', body: { utr: val } });
            closeModal();
            toast('UTR submitted! Admin will verify and process your request shortly.', 'success', 5500);
            if (typeof onSubmitted === 'function') {
              onSubmitted();
            } else {
              activateDashTab('orders');
              loadOrders(false);
            }
          } catch (err) {
            utrError.textContent = err.message;
            utrError.hidden = false;
          } finally {
            submitBtn.disabled = false;
          }
        },
      },
      el('div', { class: 'field' }, el('label', { class: 'field-label', for: 'modalUtrInput', text: 'Step 2: Enter UPI UTR / Reference Number *' }), utrInput, utrError),
      submitBtn
    );

    const canPayWallet = walletOrder && state.walletBalance >= Number(walletOrder.price_charged_inr);
    const walletBanner = canPayWallet
      ? el(
          'div',
          { class: 'banner banner-success row-between' },
          el('span', {}, 'Wallet balance available: ', el('strong', { class: 'mono', text: formatInr(state.walletBalance) })),
          el('button', {
            type: 'button',
            class: 'btn btn-primary btn-sm',
            text: `Pay Instantly (${formatInr(walletOrder.price_charged_inr)})`,
            onClick: () => payOrderFromWalletUi(walletOrder),
          })
        )
      : null;

    openModal({
      title,
      subtitle,
      wide: true,
      bodyNodes: [
        walletBanner,
        rejectReason
          ? el('div', { class: 'banner banner-danger', text: `Previous payment rejected: ${rejectReason}` })
          : null,
        el(
          'div',
          { class: 'pay-modal-grid' },
          el(
            'div',
            { class: 'qr-panel' },
            el('div', { class: 'qr-frame-outer' }, el('div', { class: 'qr-frame-inner' }, el('img', { src: payment.qr_data_url, width: 212, height: 212, alt: `UPI payment QR for ${formatInr(payment.amount_inr)}` }))),
            el(
              'div',
              { class: 'row', style: 'justify-content:center;' },
              el('a', { class: 'btn btn-secondary btn-sm', href: payment.upi_uri, text: 'Open UPI App' }),
              payment.pay_url
                ? el('a', {
                    class: 'btn btn-secondary btn-sm',
                    href: payment.pay_url,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                    text: 'PayFlow Checkout',
                  })
                : null,
              el('button', {
                type: 'button',
                class: 'btn btn-ghost btn-sm',
                text: 'Copy UPI ID',
                onClick: async () => {
                  try {
                    await navigator.clipboard.writeText(payment.upi_id);
                    toast('UPI ID copied.', 'info', 2500);
                  } catch {
                    toast(`UPI ID: ${payment.upi_id}`, 'info');
                  }
                },
              })
            )
          ),
          el(
            'div',
            { class: 'stack' },
            el(
              'div',
              { class: 'card-subtle stack', style: 'gap:8px;' },
              el('span', { class: 'micro-label', text: 'Step 1 · Scan & Pay Exact Amount' }),
              el('div', { class: 'mono', style: 'font-size:28px;font-weight:700;line-height:1.1;', text: formatInr(payment.amount_inr) }),
              el('div', { class: 'field-hint' }, 'Payee: ', el('strong', { text: payment.payee_name })),
              el('div', { class: 'field-hint' }, 'UPI ID: ', el('span', { class: 'mono', text: payment.upi_id })),
              el('div', { class: 'field-hint' }, 'Ref: ', el('span', { class: 'mono', text: payment.txn_ref }))
            ),
            form
          )
        ),
      ].filter(Boolean),
    });
  }

  function openOrderDetailsModal(o) {
    const kv = el('div', { class: 'kv-list' });
    const entries = [
      ['Order Code', o.order_code],
      ['Reference Order ID', o.primeapi_order_id || 'Pending dispatch'],
      ['Application No.', o.application_id],
      ['Date of Birth', o.dob],
      ['SMS Password', o.password || o.password_masked],
      ['State', o.state],
      ['Amount Charged', formatInr(o.price_charged_inr)],
      ['Payment Status', o.payment_status],
      ['UTR Reference', o.utr || '—'],
      ['Created (IST)', formatIst(o.created_at)],
      ['Last Status Check', formatIst(o.last_status_check_at)],
      ['Processed (IST)', formatIst(o.processed_at)],
    ];
    for (const [k, v] of entries) {
      kv.appendChild(el('span', { class: 'kv-key', text: k }));
      kv.appendChild(el('span', { class: 'kv-val mono', text: v }));
    }

    const body = [
      el('div', { class: 'row-between' }, el('span', { class: 'field-label', text: 'Current Status' }), statusBadge(o.order_status)),
      o.order_status === 'PROCESSING'
        ? renderLiveProgress({ label: 'Processing automatically in background — live progress updates automatically.' })
        : null,
      kv,
    ];
    if (o.payment_reject_reason) {
      body.push(el('div', { class: 'banner banner-danger', text: `Payment note: ${o.payment_reject_reason}` }));
    }
    // Highlight Remark & Status Message separately via safe textContent (deduplicates exact matches).
    const remarkTrim = String(o.primeapi_remark || '').trim();
    const msgTrim = String(o.primeapi_message || '').trim();
    if (remarkTrim) {
      body.push(renderRemarkBox(remarkTrim, { label: 'Remark', status: o.order_status }));
    }
    if (msgTrim && msgTrim.toLowerCase() !== remarkTrim.toLowerCase()) {
      body.push(renderRemarkBox(msgTrim, { label: 'Status Message', status: o.order_status }));
    }
    if (o.primeapi_refunded || o.user_refunded) {
      body.push(
        el('div', {
          class: 'banner banner-info',
          text: o.user_refunded
            ? 'Your order amount has been marked refunded.'
            : 'Rejected upstream (auto-refunded to provider wallet). Customer refund is pending review.',
        })
      );
    }

    const foot = [el('button', { type: 'button', class: 'btn btn-secondary', text: 'Close', onClick: () => closeModal() })];
    if ((o.order_status === 'COMPLETED' || o.order_status === 'REJECTED') && o.screenshot_available) {
      foot.unshift(
        el('button', {
          type: 'button',
          class: o.order_status === 'REJECTED' ? 'btn btn-secondary' : 'btn btn-primary',
          text: o.order_status === 'REJECTED' ? 'View Status Card' : 'View Screenshot',
          onClick: () => openScreenshotModal(o),
        })
      );
    }

    openModal({ title: `Order ${o.order_code}`, bodyNodes: body, footerNodes: foot });
  }

  function openScreenshotModal(o) {
    const viewUrl = `/api/orders/${o.id}/screenshot`;
    const downloadUrl = `/api/orders/${o.id}/screenshot?download=1`;
    const isRejected = o.order_status === 'REJECTED';
    openModal({
      title: `${isRejected ? 'Status Card' : 'Completion Screenshot'} — ${o.order_code}`,
      subtitle: `Application ${o.application_id}`,
      wide: true,
      bodyNodes: [
        el('img', { class: 'proof-img', src: viewUrl, alt: `${isRejected ? 'Status card' : 'Completion screenshot'} for order ${o.order_code}` }),
        o.primeapi_message
          ? renderRemarkBox(o.primeapi_message, { label: 'Remark / Status Note', status: o.order_status })
          : null,
      ].filter(Boolean),
      footerNodes: [
        el('a', {
          class: 'btn btn-primary',
          href: downloadUrl,
          download: `${o.order_code}-${isRejected ? 'status-card' : 'screenshot'}`,
          text: isRejected ? 'Download Status Card' : 'Download Screenshot',
        }),
        el('button', { type: 'button', class: 'btn btn-secondary', text: 'Close', onClick: () => closeModal() }),
      ],
    });
  }

  function renderSessionsTable() {
    const container = $('sessionsTableContainer');
    clear(container);
    const sessions = state.sessions || [];
    const wrap = el('div', { class: 'table-wrap' });
    const tbl = el('table');
    tbl.appendChild(
      el('thead', {}, el('tr', {}, ['Method', 'IP Address', 'Browser', 'Last Active (IST)', 'Status'].map((h) => el('th', { text: h }))))
    );
    const tbody = el('tbody');
    const sessPreview = sliceForPreview(sessions, { expanded: state.expandedLists.sessions, limit: 5 });
    for (const s of sessPreview.visible) {
      tbody.appendChild(
        el(
          'tr',
          {},
          el('td', {}, el('span', { class: 'badge badge-info', text: s.login_method.toUpperCase() })),
          el('td', { class: 'mono cell-sub', text: s.ip_address || '—' }),
          el('td', { class: 'cell-sub', text: (s.user_agent || 'Browser').slice(0, 64) }),
          el('td', { class: 'mono cell-sub', text: formatIst(s.last_seen_at) }),
          el('td', {}, s.is_current ? el('span', { class: 'badge badge-success', text: 'This device' }) : el('span', { class: 'cell-sub', text: 'Active' }))
        )
      );
    }
    tbl.appendChild(tbody);
    wrap.appendChild(tbl);
    enableMobileCards(wrap);
    container.appendChild(wrap);
    const sessFooter = sessPreview.hasMore
      ? renderViewAllFooter({
          total: sessPreview.total,
          visibleCount: sessPreview.visible.length,
          expanded: state.expandedLists.sessions,
          label: 'sessions',
          scrollTarget: $('sessionsTableContainer'),
          onToggle: (next) => {
            state.expandedLists.sessions = next;
            renderSessionsTable();
          },
        })
      : null;
    if (sessFooter) container.appendChild(sessFooter);
  }

  async function loadSessions() {
    try {
      const res = await request('/api/auth/sessions');
      state.sessions = res.data.sessions || [];
      renderSessionsTable();
    } catch (err) {
      toast(err.message, 'danger');
    }
  }

  // Client-side photo compression matching PrimeAPI's live UI (max 1280px side, JPEG <= 1500 KB).
  async function compressPhotoFile(file) {
    if (!/\.(jpe?g|png)$/i.test(file.name) && !['image/jpeg', 'image/png'].includes(file.type)) {
      throw new Error('Select a JPG or PNG image file.');
    }
    if (file.size < 2048) throw new Error('Image is too small (minimum 2 KB).');
    if (file.size > 15 * 1024 * 1024) throw new Error('Image exceeds 15 MB maximum upload size.');

    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Could not read the image file.'));
      reader.readAsDataURL(file);
    });

    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('Selected file is not a valid image.'));
      i.src = dataUrl;
    });

    if (img.naturalWidth < 50 || img.naturalHeight < 50) {
      throw new Error('Photo resolution must be at least 50×50 pixels.');
    }

    const maxSide = 1280;
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    let quality = 0.9;
    let out = canvas.toDataURL('image/jpeg', quality);
    while (out.length * 0.75 > 1500 * 1024 && quality > 0.45) {
      quality = Math.max(0.45, quality - 0.1);
      out = canvas.toDataURL('image/jpeg', quality);
    }
    const estKb = Math.round((out.length * 0.75) / 1024);
    return { dataUri: out, width: canvas.width, height: canvas.height, estKb };
  }

  function wireEvents() {
    bindTabGroup(
      [
        { tabId: 'tabLogin', panelId: 'panelLogin', key: 'login' },
        { tabId: 'tabRegister', panelId: 'panelRegister', key: 'register' },
      ],
      () => stopQrLoginLoop()
    );

    bindTabGroup(
      [
        { tabId: 'dashTabOrders', panelId: 'dashPanelOrders', key: 'orders' },
        { tabId: 'dashTabNew', panelId: 'dashPanelNew', key: 'new' },
        { tabId: 'dashTabWallet', panelId: 'dashPanelWallet', key: 'wallet' },
        { tabId: 'dashTabServiceHistory', panelId: 'dashPanelServiceHistory', key: 'svchistory' },
        { tabId: 'dashTabResets', panelId: 'dashPanelResets', key: 'resets' },
        { tabId: 'dashTabSecurity', panelId: 'dashPanelSecurity', key: 'security' },
      ],
      (key) => {
        setHomeSectionsHidden(key === 'wallet');
        if (key === 'wallet') loadWallet();
        if (key === 'svchistory' && window.SDCatalog) window.SDCatalog.loadServiceOrders();
        if (key === 'security') loadSessions();
      }
    );

    const openWalletInPlace = (e) => {
      if (e && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button === 1)) return;
      if (e) e.preventDefault();
      activateDashTab('wallet');
      setBottomNavActive('wallet');
      $('dashPanelWallet').scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    $('headerAddMoneyBtn').addEventListener('click', () => openWalletInPlace());
    const headerWalletLink = $('headerWalletBalance');
    if (headerWalletLink) headerWalletLink.addEventListener('click', openWalletInPlace);
    const heroWallet = $('heroWalletPill');
    if (heroWallet) heroWallet.addEventListener('click', openWalletInPlace);
    const heroAvatar = $('heroAvatarBtn');
    if (heroAvatar) {
      heroAvatar.addEventListener('click', () => {
        activateDashTab('security');
        setBottomNavActive('security');
        $('dashPanelSecurity').scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
    const heroBell = $('heroBellBtn');
    if (heroBell) {
      heroBell.addEventListener('click', () => {
        openNotificationsModal();
      });
    }
    const heroSearch = $('heroSearchInput');
    if (heroSearch) {
      heroSearch.addEventListener('input', () => {
        const val = heroSearch.value;
        if (window.SDCatalog) window.SDCatalog.setSearchQuery(val);
        $('orderSearchInput').value = val;
        applyOrdersFilter();
      });
    }

    document.querySelectorAll('[data-qa-action]').forEach((tile) => {
      tile.addEventListener('click', () => {
        const action = tile.getAttribute('data-qa-action');
        if (action === 'new') {
          activateDashTab('new');
          $('dashPanelNew').scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else if (action === 'wallet' || action === 'upi') {
          activateDashTab('wallet');
          setBottomNavActive('wallet');
          $('dashPanelWallet').scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else if (action === 'ledger') {
          activateDashTab('wallet');
          setBottomNavActive('wallet');
          loadWallet();
          $('walletTxContainer').scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else if (action === 'orders') {
          $('orderStatusFilter').value = '';
          syncOrderFilterUI('');
          activateDashTab('orders');
          setBottomNavActive('orders');
          applyOrdersFilter();
          $('dashPanelOrders').scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else if (action === 'proofs') {
          $('orderStatusFilter').value = 'GROUP_APPROVED';
          syncOrderFilterUI('GROUP_APPROVED');
          activateDashTab('orders');
          setBottomNavActive('orders');
          applyOrdersFilter();
          $('dashPanelOrders').scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else if (action === 'pending') {
          $('orderStatusFilter').value = 'GROUP_PENDING';
          syncOrderFilterUI('GROUP_PENDING');
          activateDashTab('orders');
          setBottomNavActive('orders');
          applyOrdersFilter();
          $('dashPanelOrders').scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else if (action === 'resets') {
          activateDashTab('resets');
          $('dashPanelResets').scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else if (action === 'security') {
          activateDashTab('security');
          setBottomNavActive('security');
          $('dashPanelSecurity').scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    });

    document.querySelectorAll('[data-bnav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        navigateToSection(btn.getAttribute('data-bnav'));
      });
    });
    document.querySelectorAll('[data-dnav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        navigateToSection(btn.getAttribute('data-dnav'));
      });
    });
    const syncBtn = $('syncProviderStatusBtn');
    if (syncBtn) {
      syncBtn.addEventListener('click', async () => {
        syncBtn.disabled = true;
        const orig = syncBtn.textContent;
        syncBtn.textContent = 'Syncing…';
        try {
          const res = await request('/api/orders/sync-status', { method: 'POST' });
          applyStatusSummary(res.data.summary);
          await loadOrders(false);
          toast(
            `Checked ${res.data.checked_count} active order(s) with API provider (${res.data.updated_count} updated).`,
            'success'
          );
        } catch (err) {
          toast(err.message || 'Status sync failed.', 'danger');
        } finally {
          syncBtn.disabled = false;
          syncBtn.textContent = orig;
        }
      });
    }
    document.querySelectorAll('[data-status-jump]').forEach((cardBtn) => {
      cardBtn.addEventListener('click', () => {
        const statusVal = cardBtn.getAttribute('data-status-jump') || '';
        const nextVal = $('orderStatusFilter').value === statusVal ? '' : statusVal;
        $('orderStatusFilter').value = nextVal;
        syncOrderFilterUI(nextVal);
        activateDashTab('orders');
        setBottomNavActive('orders');
        applyOrdersFilter();
        $('dashPanelOrders').scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });

    document.querySelectorAll('[data-order-filter-pill]').forEach((pill) => {
      pill.addEventListener('click', () => {
        const statusVal = pill.getAttribute('data-order-filter-pill') || '';
        $('orderStatusFilter').value = statusVal;
        syncOrderFilterUI(statusVal);
        applyOrdersFilter();
      });
    });

    $('reloadOrdersBtn').addEventListener('click', () => {
      loadOrders(true);
      loadStatusSummary();
    });
    const qrRefBtn = $('qrRefreshBtn');
    if (qrRefBtn) qrRefBtn.addEventListener('click', () => startQrChallenge());

    document.querySelectorAll('[data-topup-preset]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const val = chip.getAttribute('data-topup-preset');
        $('walletAmountInput').value = val;
        setFieldError('walletAmountInput', '');
        setBanner('walletTopupBanner', '');
      });
    });

    $('walletTopupForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      setBanner('walletTopupBanner', '');
      setFieldError('walletAmountInput', '');
      const minAmt = Number(state.config?.min_wallet_topup_inr ?? 500);
      const amount = Number($('walletAmountInput').value);
      if (!Number.isFinite(amount) || amount < minAmt) {
        setFieldError('walletAmountInput', `Minimum amount to add to wallet is ${formatInr(minAmt)}.`);
        return;
      }
      const btn = $('walletTopupSubmitBtn');
      btn.disabled = true;
      try {
        const res = await request('/api/wallet/topups', { method: 'POST', body: { amount } });
        await loadWallet();
        showUpiQrModal({
          title: `Add ${formatInr(res.data.payment.amount_inr)} to Wallet`,
          subtitle: `Top-up ${res.data.topup.topup_code} • UPI ${res.data.payment.upi_id}`,
          payment: res.data.payment,
          rejectReason: null,
          submitUrl: `/api/wallet/topups/${res.data.topup.id}/utr`,
          onSubmitted: () => {
            activateDashTab('wallet');
            loadWallet();
          },
        });
      } catch (err) {
        if (err.field === 'amount') setFieldError('walletAmountInput', err.message);
        else setBanner('walletTopupBanner', err.message);
      } finally {
        btn.disabled = false;
      }
    });

    $('orderSearchInput').addEventListener('input', () => {
      applyOrdersFilter();
    });
    $('orderStatusFilter').addEventListener('change', () => {
      syncOrderFilterUI();
      applyOrdersFilter();
    });

    // Auth forms
    const forgotBtn = $('forgotPasswordBtn');
    if (forgotBtn) {
      forgotBtn.addEventListener('click', () => {
        const idInput = el('input', {
          class: 'input',
          type: 'text',
          autocomplete: 'username',
          placeholder: 'you@example.com or 9876543210',
          value: $('loginIdentifier').value.trim(),
          required: true,
        });
        const banner = el('div', { class: 'banner', role: 'alert', hidden: true });
        const submitBtn = el('button', {
          type: 'submit',
          class: 'btn btn-primary btn-block',
          text: 'Request Password Reset Link',
        });
        const form = el(
          'form',
          {
            class: 'stack',
            onSubmit: async (e) => {
              e.preventDefault();
              banner.hidden = true;
              const identifier = idInput.value.trim();
              if (!identifier) {
                banner.className = 'banner banner-danger';
                banner.textContent = 'Enter your registered email address or mobile number.';
                banner.hidden = false;
                return;
              }
              submitBtn.disabled = true;
              try {
                const res = await request('/api/auth/forgot-password', {
                  method: 'POST',
                  body: { identifier },
                });
                banner.className = 'banner banner-success';
                banner.textContent =
                  res.data?.message ||
                  'If an account matches, a single-use reset link has been prepared (valid 15 minutes).';
                banner.hidden = false;
                submitBtn.hidden = true;
              } catch (err) {
                banner.className = 'banner banner-danger';
                banner.textContent = err.message || 'Could not submit reset request.';
                banner.hidden = false;
                submitBtn.disabled = false;
              }
            },
          },
          banner,
          el(
            'div',
            { class: 'field' },
            el('label', { class: 'field-label', text: 'Registered Email or Mobile Number' }),
            idInput
          ),
          submitBtn
        );
        openModal({
          title: 'Forgot password?',
          subtitle: 'Enter your email or mobile number to request a single-use 15-minute reset link.',
          bodyNodes: [form],
          footerNodes: [
            el('button', { type: 'button', class: 'btn btn-secondary', text: 'Close', onClick: () => closeModal() }),
          ],
        });
      });
    }

    $('panelLogin').addEventListener('submit', async (e) => {
      e.preventDefault();
      setBanner('loginBanner', '');
      setFieldError('loginIdentifier', '');
      setFieldError('loginPassword', '');
      const btn = $('loginSubmitBtn');
      btn.disabled = true;
      try {
        const res = await request('/api/auth/login', {
          method: 'POST',
          body: {
            identifier: $('loginIdentifier').value.trim(),
            password: $('loginPassword').value,
          },
        });
        setCsrfToken(res.data.csrf_token);
        state.user = res.data.user;
        $('panelLogin').reset();
        toast('Welcome back!', 'success');
        renderView();
      } catch (err) {
        if (err.field === 'identifier') setFieldError('loginIdentifier', err.message);
        else if (err.field === 'password') setFieldError('loginPassword', err.message);
        else setBanner('loginBanner', err.message);
      } finally {
        btn.disabled = false;
      }
    });

    $('panelRegister').addEventListener('submit', async (e) => {
      e.preventDefault();
      setBanner('registerBanner', '');
      ['regName', 'regEmail', 'regPhone', 'regState', 'regCity', 'regPassword', 'regConfirmPassword'].forEach((id) =>
        setFieldError(id, '')
      );
      const nameVal = $('regName').value.trim();
      const emailVal = $('regEmail').value.trim();
      const phoneVal = $('regPhone').value.trim();
      const stateVal = $('regState').value.trim();
      const cityVal = $('regCity').value.trim();
      const passwordVal = $('regPassword').value;
      const confirmVal = $('regConfirmPassword').value;
      let hasErr = false;
      if (nameVal.length < 2 || nameVal.length > 80) {
        setFieldError('regName', 'Full name must be between 2 and 80 characters.');
        hasErr = true;
      }
      if (!emailVal || emailVal.length > 160) {
        setFieldError('regEmail', 'Enter a valid email address (max 160 characters).');
        hasErr = true;
      }
      if (phoneVal.length > 13 || phoneVal.replace(/\D/g, '').length < 10) {
        setFieldError('regPhone', 'Enter a valid 10-digit Indian mobile number.');
        hasErr = true;
      }
      if (!stateVal) {
        setFieldError('regState', 'Select your State or Union Territory.');
        hasErr = true;
      }
      if (cityVal.length < 2 || cityVal.length > 80) {
        setFieldError('regCity', 'City name must be between 2 and 80 characters.');
        hasErr = true;
      }
      if (passwordVal.length < 8 || passwordVal.length > 128) {
        setFieldError('regPassword', 'Password must be between 8 and 128 characters.');
        hasErr = true;
      }
      if (confirmVal !== passwordVal) {
        setFieldError('regConfirmPassword', 'Passwords do not match.');
        hasErr = true;
      }
      if (hasErr) return;

      const btn = $('registerSubmitBtn');
      btn.disabled = true;
      try {
        const res = await request('/api/auth/register', {
          method: 'POST',
          body: {
            name: nameVal,
            email: emailVal,
            phone: phoneVal,
            state: stateVal,
            city: cityVal,
            password: passwordVal,
            confirm_password: confirmVal,
          },
        });
        setCsrfToken(res.data.csrf_token);
        state.user = res.data.user;
        $('panelRegister').reset();
        toast('Account created successfully.', 'success');
        renderView();
      } catch (err) {
        const fieldMap = {
          name: 'regName',
          email: 'regEmail',
          phone: 'regPhone',
          state: 'regState',
          city: 'regCity',
          password: 'regPassword',
          confirm_password: 'regConfirmPassword',
        };
        if (err.field && fieldMap[err.field]) setFieldError(fieldMap[err.field], err.message);
        else setBanner('registerBanner', err.message);
      } finally {
        btn.disabled = false;
      }
    });

    $('headerLogoutBtn').addEventListener('click', async () => {
      try {
        await request('/api/auth/logout', { method: 'POST' });
      } catch {
        // Ignore.
      }
      setCsrfToken(null);
      state.user = null;
      state.orders = [];
      state.resets = [];
      toast('Signed out.', 'info');
      renderView();
    });

    $('revokeOtherSessionsBtn').addEventListener('click', async () => {
      try {
        const res = await request('/api/auth/sessions/revoke-others', { method: 'POST' });
        toast(`Signed out ${res.data.revoked_count} other device(s).`, 'success');
        loadSessions();
      } catch (err) {
        toast(err.message, 'danger');
      }
    });

    // LL Exam input formatting (mirrors PrimeAPI live UI UX)
    $('llAppId').addEventListener('input', (e) => {
      e.target.value = e.target.value.replace(/\s+/g, '');
    });
    $('llDob').addEventListener('input', (e) => {
      const d = e.target.value.replace(/\D/g, '').slice(0, 8);
      if (d.length > 4) e.target.value = `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`;
      else if (d.length > 2) e.target.value = `${d.slice(0, 2)}/${d.slice(2)}`;
      else e.target.value = d;
    });
    $('llPassword').addEventListener('input', (e) => {
      e.target.value = e.target.value.replace(/\s+/g, '').toUpperCase();
    });

    $('llPhoto').addEventListener('change', async (e) => {
      setFieldError('llPhoto', '');
      const file = e.target.files?.[0];
      if (!file) {
        state.compressedPhotoDataUri = null;
        $('llPhotoPreview').hidden = true;
        $('llPhotoClearBtn').hidden = true;
        return;
      }
      try {
        const compressed = await compressPhotoFile(file);
        state.compressedPhotoDataUri = compressed.dataUri;
        $('llPhotoPreview').src = compressed.dataUri;
        $('llPhotoPreview').hidden = false;
        $('llPhotoClearBtn').hidden = false;
        $('llPhotoMeta').textContent = `Ready: ${compressed.width}×${compressed.height} px JPEG (~${compressed.estKb} KB).`;
      } catch (err) {
        state.compressedPhotoDataUri = null;
        $('llPhotoPreview').hidden = true;
        $('llPhotoClearBtn').hidden = true;
        e.target.value = '';
        setFieldError('llPhoto', err.message);
      }
    });

    $('llPhotoClearBtn').addEventListener('click', () => {
      state.compressedPhotoDataUri = null;
      $('llPhoto').value = '';
      $('llPhotoPreview').hidden = true;
      $('llPhotoClearBtn').hidden = true;
      $('llPhotoMeta').textContent = 'Helps the face check pass. Clear plain background, max 15 MB selected (compressed automatically to ≤1.5 MB JPEG).';
    });

    $('newOrderForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      setBanner('newOrderBanner', '');
      ['llAppId', 'llDob', 'llPassword', 'llState', 'llPhoto'].forEach((id) => setFieldError(id, ''));
      const btn = $('newOrderSubmitBtn');
      if (!$('llState').value) {
        setFieldError('llState', 'Select a valid State or Union Territory from the list.');
        $('llState').focus();
        return;
      }
      btn.disabled = true;
      try {
        const res = await request('/api/orders', {
          method: 'POST',
          body: {
            application_id: $('llAppId').value.trim(),
            dob: $('llDob').value.trim(),
            password: $('llPassword').value.trim(),
            state: $('llState').value,
            photo: state.compressedPhotoDataUri || null,
          },
        });
        $('newOrderForm').reset();
        populateStatesDropdown();
        state.compressedPhotoDataUri = null;
        $('llPhotoPreview').hidden = true;
        $('llPhotoClearBtn').hidden = true;

        if (typeof res.data.wallet_balance_inr === 'number') {
          updateWalletDisplays(res.data.wallet_balance_inr);
        }
        await Promise.all([loadOrders(false), loadWallet()]);
        if (res.data.dispatch_error) {
          toast(`Order ${res.data.order.order_code} paid from wallet, pending retry: ${res.data.dispatch_error}`, 'warn', 6500);
        } else {
          toast(`Order ${res.data.order.order_code} submitted! ${formatInr(res.data.order.price_charged_inr)} deducted from wallet.`, 'success', 5500);
        }
        activateDashTab('orders');
      } catch (err) {
        if (err.data && typeof err.data.wallet_balance_inr === 'number') {
          updateWalletDisplays(err.data.wallet_balance_inr);
        }
        const map = {
          application_id: 'llAppId',
          dob: 'llDob',
          password: 'llPassword',
          state: 'llState',
          photo: 'llPhoto',
        };
        if (err.field && map[err.field]) setFieldError(map[err.field], err.message);
        else setBanner('newOrderBanner', err.message);
        if (err.status === 402) toast(err.message, 'warn', 6000);
      } finally {
        btn.disabled = false;
      }
    });
  }

  async function init() {
    wireEvents();
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', (evt) => {
        const msg = evt.data;
        if (!msg || !state.user) return;
        if (msg.type === 'sd-push-event') {
          if (msg.title) toast(msg.body ? `${msg.title} — ${msg.body}` : msg.title, 'info', 6000);
          loadOrders(false);
          loadWallet();
        }
      });
    }
    // Kick off catalog prefetch in parallel with config + session bootstrap to eliminate boot waterfall.
    if (window.SDServicesNav && typeof window.SDServicesNav.fetchCatalogOnce === 'function') {
      window.SDServicesNav.fetchCatalogOnce();
    }
    try {
      const [cfgRes, meRes] = await Promise.all([request('/api/config'), request('/api/auth/me')]);
      state.config = cfgRes.data;
      applyConfigUi();
      if (meRes.data?.authenticated) {
        setCsrfToken(meRes.data.csrf_token);
        state.user = meRes.data.user;
      }
    } catch (err) {
      toast(err.message || 'Unable to reach server.', 'danger');
    }
    renderView({ isBoot: true });
    if (window.SDCatalog) {
      await window.SDCatalog.init({
        isAuthenticated: () => Boolean(state.user),
        getWalletBalance: () => state.walletBalance,
        onBalanceUpdate: (bal) => updateWalletDisplays(bal),
        onOpenLlExamForm: () => {
          activateDashTab('new');
          $('dashPanelNew').scrollIntoView({ behavior: 'smooth', block: 'start' });
        },
        onOpenWallet: () => {
          activateDashTab('wallet');
          setBottomNavActive('wallet');
          $('dashPanelWallet').scrollIntoView({ behavior: 'smooth', block: 'start' });
        },
        onRequireLogin: () => {
          window.scrollTo({ top: 0, behavior: 'smooth' });
          const isTouchLike =
            (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse), (hover: none)').matches) ||
            (navigator.maxTouchPoints > 0 && window.innerWidth <= 900);
          if (!isTouchLike) {
            const idInput = $('loginIdentifier');
            if (idInput) idInput.focus();
          }
        },
      });
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
