/* Dedicated Individual Service Page Controller (/services/:slug, CSP-safe, zero innerHTML) */
(function () {
  const { request, setCsrfToken, toast } = window.SDApi;
  const { el, clear, formatInr, formatIst, statusBadge, renderLiveProgress, renderInputChips, renderServiceResponseDetails, renderRemarkBox, renderEmptyState, svgIcon, enableMobileCards, sliceForPreview, renderViewAllFooter } = window.SDUi;

  const CATEGORY_ICONS = {
    'll-exam': ['M12 15a5 5 0 1 0 0-10 5 5 0 0 0 0 10z', 'M8.5 14.5L7 22l5-3 5 3-1.5-7.5'],
    'driving-licence': ['M5 17h14v-5l-2-5H7l-2 5v5z', 'M7.5 17a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM16.5 17a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z'],
    aadhaar: ['M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', 'M9 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM14 9h4M14 13h4M6 17c1-1.5 5-1.5 6 0'],
    pan: ['M6 4h11M6 9h11M9 4c4 0 5 5 0 5H6l8 11'],
    vehicle: ['M5 16a3 3 0 1 0 6 0 3 3 0 0 0-6 0zM15 16a3 3 0 1 0 6 0 3 3 0 0 0-6 0z', 'M10 16h5l-2-7h-4M13 6h3l2 3'],
    'voter-id': ['M12 3a6 6 0 0 1 6 6c0 4-6 8-6 8s-6-4-6-8a6 6 0 0 1 6-6z', 'M9 9l2 2 4-4M8 21h8'],
    'ration-card': ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z', 'M14 2v6h6M8 13h8M8 17h6'],
    bank: ['M3 10l9-6 9 6H3z', 'M5 10v8M9 10v8M15 10v8M19 10v8M3 18h18'],
    upi: ['M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4z', 'M14 14h3v3h-3zM18 18h2v2h-2zM14 20h2'],
    uan: ['M4 7h16v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7z', 'M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M4 12h16'],
    ayushman: ['M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z', 'M12 8v8M8 12h8'],
    farmer: ['M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.5 19 2c1 2 2 4.2 2 8 0 5.5-4.8 10-10 10z', 'M2 21c0-3 1.9-5.4 5.1-6C9.5 14.5 12 13 13 12'],
    business: ['M3 21h18M5 21V7l7-4 7 4v14', 'M9 11h2M13 11h2M9 15h2M13 15h2'],
    gst: ['M5 3h14v18l-2.5-2-2.5 2-2-2-2 2-2.5-2L5 21V3z', 'M8 8h8M8 12h8M8 16h5'],
    passport: ['M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z', 'M2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20'],
    otp: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10z', 'M8 10h8M8 14h5'],
    certificate: ['M12 15a5 5 0 1 0 0-10 5 5 0 0 0 0 10z', 'M8.5 14.5L7 22l5-3 5 3-1.5-7.5'],
    utility: ['M13 2L3 14h8l-1 8 10-12h-8l1-8z'],
    'birth-certificate': ['M12 2l2.9 6.26L22 9.27l-5 4.87L18.18 21 12 17.77 5.82 21 7 14.14 2 9.27l7.1-1.01L12 2z'],
    'death-certificate': ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z', 'M14 2v6h6M9 14h6'],
    insurance: ['M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z', 'M9 12l2 2 4-4'],
    puc: ['M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.5 19 2c1 2 2 4.2 2 8 0 5.5-4.8 10-10 10z', 'M8 15c2-2 4-3 7-4'],
    challan: ['M9 2h6a3 3 0 0 1 3 3v14a3 3 0 0 1-3 3H9a3 3 0 0 1-3-3V5a3 3 0 0 1 3-3z', 'M12 6a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8zM12 10.6a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8zM12 15.2a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8z'],
  };

  const TYPE_BADGES = {
    pdf: { label: 'PDF', cls: 'badge-danger' },
    image: { label: 'IMAGE', cls: 'badge-info' },
    otp: { label: 'OTP', cls: 'badge-warn' },
    async: { label: 'TRACKED', cls: 'badge-info' },
    callback: { label: '1 HR CALL', cls: 'badge-warn' },
    json: { label: 'INSTANT', cls: 'badge-success' },
  };

  const AUDIT_TONE = {
    OK: 'badge-success',
    PENDING: 'badge-warn',
    FAILED: 'badge-danger',
    BLOCKED: 'badge-danger',
    REFUNDED: 'badge-info',
  };

  // Exact Insurance Terms & Disclaimer (Term #7 intentionally removed per product specification).
  const INSURANCE_TERMS = Object.freeze([
    'This service is available for all types of vehicles, subject to eligibility.',
    'Insurance details are generally updated on mParivahan/online within 24 to 72 hours.',
    'In some cases, processing may take up to 7 working days due to technical or system delays.',
    'No refund will be provided once the insurance details are successfully reflected on mParivahan/online.',
    'Customers are eligible for a full refund only if the insurance is not updated within 7 working days, subject to verification.',
    'This service is intended only for online document purposes.',
  ]);

  const PUC_TERMS = Object.freeze([
    'OTP verification is mandatory for this service. The OTP will be sent by our Team manually, and our representative will contact the customer directly.',
    'The vehicle must have a valid Mobile Number linked to it.',
    'PUC will be done in 1 hour or less; in some cases it can take time.',
    'Please ensure the vehicle number, mobile number and photos are accurate and readable before submitting.',
    'After submitting the request, you can check the application status through the portal.',
    'Submission of the application does not guarantee approval and remains subject to verification and acceptance by the relevant authority/portal.',
  ]);

  const PUC_IMPORTANT_NOTICE =
    'Important: If the customer does not receive or respond to the verification call, our representative may reject the submitted data/service request.';

  const TWO_WHEELER_TYPES = new Set(['Motorcycle (2W)', 'Scooter (2W)']);

  const INSURANCE_TYPE_META = Object.freeze({
    '3rd Party': { title: '3rd Party', sub: 'Standard third-party cover' },
    'Non Guaranteed': { title: 'Non Guaranteed', sub: 'Car & non-2W only' },
  });

  const state = {
    user: null,
    walletBalance: 0,
    states: [],
    service: null,
    category: null,
    statusFilter: 'ALL',
    statusCounts: { pending: 0, processing: 0, approved: 0, rejected: 0, total: 0 },
    liveTimer: null,
    liveInFlight: false,
    historyExpanded: false,
    historyRows: [],
    auditExpanded: false,
    auditLogs: [],
  };

  function syncServiceFilterUI() {
    const cur = state.statusFilter || 'ALL';
    document.querySelectorAll('[data-svc-status-filter]').forEach((btn) => {
      const active = btn.getAttribute('data-svc-status-filter') === cur;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    document.querySelectorAll('[data-svc-filter-pill]').forEach((pill) => {
      const active = pill.getAttribute('data-svc-filter-pill') === cur;
      pill.classList.toggle('is-active', active);
      pill.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function setServiceStatusFilter(nextFilter, { scrollToHistory = false } = {}) {
    const target = !nextFilter || nextFilter === 'ALL' ? 'ALL' : nextFilter;
    state.statusFilter = state.statusFilter === target && target !== 'ALL' ? 'ALL' : target;
    syncServiceFilterUI();
    loadServiceHistory();
    if (scrollToHistory) {
      const hc = $('svcHistoryCard');
      if (hc && !hc.hidden) hc.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function $(id) {
    return document.getElementById(id);
  }

  function formatPrice(amount, isCallback = false) {
    const n = Number(amount || 0);
    if (n <= 0) return isCallback ? 'Free Request' : 'Free';
    return formatInr(n);
  }

  function getSlugFromPath() {
    const parts = window.location.pathname.split('/').filter(Boolean);
    if (parts.length >= 2 && parts[0] === 'services') return decodeURIComponent(parts[1]).toLowerCase();
    return '';
  }

  async function compressImageForService(file) {
    if (!/\.(jpe?g|png)$/i.test(file.name) && !['image/jpeg', 'image/png'].includes(file.type)) {
      throw new Error('Select a JPG or PNG image.');
    }
    if (file.size < 2048) throw new Error('Image is too small (min 2 KB).');
    if (file.size > 15 * 1024 * 1024) throw new Error('Image exceeds 15 MB limit.');
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Could not read file.'));
      reader.readAsDataURL(file);
    });
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('Invalid image file.'));
      i.src = dataUrl;
    });
    const maxSide = 1280;
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    let q = 0.88;
    let out = canvas.toDataURL('image/jpeg', q);
    while (out.length * 0.75 > 1500 * 1024 && q > 0.45) {
      q = Math.max(0.45, q - 0.1);
      out = canvas.toDataURL('image/jpeg', q);
    }
    return out;
  }

  async function readFileAsDataUri(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Could not read file.'));
      reader.readAsDataURL(file);
    });
  }

  function renderResult(order) {
    const card = $('svcResultCard');
    const body = $('svcResultBody');
    clear(body);
    card.hidden = false;
    $('svcResultSub').textContent = `Order ${order.order_code} • ${formatIst(order.created_at)}`;
    clear($('svcResultBadge'));
    $('svcResultBadge').appendChild(statusBadge(order.status));

    const isChallan = order.service_slug === 'traffic-rto-challan';
    const isChallanUnpaid = isChallan && !order.paid;
    const isChallanReadyToPay = isChallanUnpaid && order.challan_stage === 'AWAITING_PAYMENT' && order.status === 'PENDING';
    const challanBaseAmt = isChallan && order.challan_amount_inr !== null && order.challan_amount_inr !== undefined
      ? Number(order.challan_amount_inr)
      : null;
    const challanSvcCharge = isChallan ? Number(order.service_charge_inr || 0) : 0;
    const challanTotalAmt = isChallan
      ? Number(
          order.total_amount_inr !== null && order.total_amount_inr !== undefined
            ? order.total_amount_inr
            : order.price_charged_inr || 0
        )
      : 0;
    const hasSufficientWallet = Number(state.walletBalance || 0) >= challanTotalAmt;

    body.appendChild(
      el(
        'div',
        { class: 'svc-result-kv' },
        el('span', { class: 'kv-key', text: 'Order Code' }),
        el('span', { class: 'kv-val mono', text: order.order_code }),
        order.primeapi_ref_id && order.primeapi_ref_id !== order.order_code
          ? el('span', { class: 'kv-key', text: 'Reference ID' })
          : null,
        order.primeapi_ref_id && order.primeapi_ref_id !== order.order_code
          ? el('span', { class: 'kv-val mono', text: order.primeapi_ref_id })
          : null,
        el('span', { class: 'kv-key', text: 'Total Amount' }),
        el('span', {
          class: 'kv-val mono',
          text: isChallan && order.challan_stage === 'AWAITING_QUOTE'
            ? 'Pending Quote'
            : formatPrice(isChallan ? challanTotalAmt : order.price_charged_inr, state.service.customFlow === 'manual_callback'),
        }),
        isChallan && order.challan_state ? el('span', { class: 'kv-key', text: 'State' }) : null,
        isChallan && order.challan_state ? el('span', { class: 'kv-val', text: order.challan_state }) : null,
        el('span', { class: 'kv-key', text: 'Time (IST)' }),
        el('span', { class: 'kv-val mono', text: formatIst(order.created_at) })
      )
    );
    if (order.primeapi_message) {
      body.appendChild(renderRemarkBox(order.primeapi_message, { label: 'Status Remark', status: order.status }));
    }
    if (order.has_file && !isChallanUnpaid) {
      if (order.file_mime && order.file_mime.startsWith('image/')) {
        body.appendChild(
          el('img', {
            class: 'proof-img',
            src: `/api/services/orders/${order.id}/file`,
            alt: `${state.service.name} result`,
          })
        );
      }
      body.appendChild(
        el(
          'div',
          { class: 'row' },
          el('a', {
            class: 'btn btn-download-success',
            href: `/api/services/orders/${order.id}/file?download=1`,
            text: order.file_mime === 'application/pdf' ? 'Download PDF' : 'Download Image',
          })
        )
      );
    }
    if (isChallan) {
      if (order.challan_stage === 'AWAITING_QUOTE') {
        body.appendChild(
          el(
            'div',
            { class: 'stack', style: 'gap:6px;' },
            el('span', { class: 'field-label', text: 'Service Response' }),
            el('div', { class: 'message-box', text: "We'll inform you shortly regarding for this" })
          )
        );
      } else {
        const shortfall = Math.max(0, Math.round((challanTotalAmt - Number(state.walletBalance || 0)) * 100) / 100);
        const quoteCard = el('div', { class: 'challan-quote-card' });

        if (order.has_preview) {
          quoteCard.appendChild(
            el(
              'div',
              { class: 'challan-preview-wrap' },
              el(
                'div',
                { class: 'row-between', style: 'gap:8px;flex-wrap:wrap;' },
                el('span', {
                  class: 'field-label',
                  text: isChallanUnpaid ? 'Challan Price Proof (Before Payment)' : 'Challan Price Proof (Original Quote)',
                }),
                el('a', {
                  class: 'btn btn-secondary btn-sm',
                  href: `/api/services/orders/${order.id}/challan-preview`,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  text: 'Open Full Size',
                })
              ),
              el('img', {
                class: 'challan-preview-img',
                src: `/api/services/orders/${order.id}/challan-preview`,
                alt: `Challan price proof for ${order.order_code}`,
              })
            )
          );
        } else if (order.has_final_pdf && isChallanUnpaid) {
          quoteCard.appendChild(
            el('div', { class: 'banner banner-info', text: 'Challan PDF is ready — pay from your wallet below to unlock & download it.' })
          );
        }
        if (order.paid && !order.has_final_pdf && order.challan_stage === 'PAID') {
          quoteCard.appendChild(
            el('div', { class: 'banner banner-info', text: 'Payment received! Our team is uploading your final challan PDF shortly. You will also receive an email when it is ready to download.' })
          );
        }

        const eqBar = el(
          'div',
          { class: 'challan-eq-bar', 'aria-label': 'Challan fee breakdown' },
          el(
            'div',
            { class: 'challan-eq-item' },
            el('span', { class: 'challan-eq-label', text: 'Challan Amount' }),
            el('span', { class: 'challan-eq-value mono', text: challanBaseAmt !== null ? formatInr(challanBaseAmt) : '—' })
          ),
          el(
            'div',
            { class: 'challan-eq-item' },
            el('span', { class: 'challan-eq-label', text: 'Service Charge' }),
            el('span', { class: 'challan-eq-value mono', text: formatInr(challanSvcCharge) })
          ),
          el(
            'div',
            { class: 'challan-eq-item is-total' },
            el('span', { class: 'challan-eq-label', text: 'Total Amount' }),
            el('span', { class: 'challan-eq-value mono', text: formatInr(challanTotalAmt) })
          )
        );
        quoteCard.appendChild(eqBar);

        const stateArr = Array.isArray(order.challan_states) && order.challan_states.length
          ? order.challan_states
          : order.challan_state
            ? String(order.challan_state).split(',').map((s) => s.trim()).filter(Boolean)
            : [];
        const breakdown = el(
          'div',
          { class: 'challan-breakdown' },
          stateArr.length
            ? el(
                'div',
                { class: 'challan-breakdown-row', style: 'align-items:flex-start;' },
                el('span', { text: stateArr.length > 1 ? `States (${stateArr.length})` : 'State' }),
                stateArr.length > 1
                  ? el('div', { class: 'state-chips-inline' }, ...stateArr.map((st) => el('span', { class: 'state-chip', text: st })))
                  : el('strong', { text: stateArr[0] })
              )
            : null,
          isChallanReadyToPay
            ? el(
                'div',
                { class: 'challan-breakdown-row' },
                el('span', { text: 'Your Wallet Balance' }),
                el('span', {
                  class: `mono ${hasSufficientWallet ? 'challan-wallet-ok' : 'challan-wallet-short'}`,
                  text: formatInr(state.walletBalance || 0),
                })
              )
            : null
        );
        if (stateArr.length || isChallanReadyToPay) {
          quoteCard.appendChild(breakdown);
        }

        if (isChallanReadyToPay) {
          if (hasSufficientWallet) {
            const payBtn = el('button', {
              type: 'button',
              class: 'btn btn-download-success',
              text: `Pay ${formatInr(challanTotalAmt)} from Wallet`,
              onClick: async () => {
                payBtn.disabled = true;
                try {
                  const payRes = await request(`/api/services/orders/${order.id}/pay-challan`, { method: 'POST' });
                  if (typeof payRes.data.wallet_balance_inr === 'number') {
                    state.walletBalance = payRes.data.wallet_balance_inr;
                    $('svcHeaderWalletBalance').textContent = formatInr(state.walletBalance);
                  }
                  toast(`Challan payment of ${formatInr(challanTotalAmt)} successful!`, 'success', 5000);
                  renderResult(payRes.data.order);
                  await Promise.all([loadServiceStatus(), loadServiceHistory(), loadServiceAudit()]);
                } catch (err) {
                  toast(err.message || 'Payment failed.', 'danger', 5500);
                  payBtn.disabled = false;
                }
              },
            });
            quoteCard.appendChild(el('div', { class: 'challan-actions' }, payBtn));
          } else {
            quoteCard.appendChild(
              el(
                'div',
                { class: 'banner banner-warn row-between', style: 'flex-wrap:wrap;gap:10px;' },
                el('span', { text: `Insufficient wallet balance — add at least ${formatInr(shortfall)} (min top-up ₹500) to pay.` }),
                el('a', { class: 'btn btn-primary btn-sm', href: '/?tab=wallet', text: 'Top Up Wallet' })
              )
            );
          }
        }

        body.appendChild(
          el(
            'div',
            { class: 'stack', style: 'gap:6px;' },
            el('span', { class: 'field-label', text: 'Challan Summary & Payment' }),
            quoteCard
          )
        );
      }
    } else if (order.response_data && typeof order.response_data === 'object') {
      const safeExternalUrl = (rawUrl) => {
        if (typeof rawUrl !== 'string') return null;
        try {
          const parsed = new URL(rawUrl);
          return parsed.protocol === 'https:' ? parsed.toString() : null;
        } catch {
          return null;
        }
      };
      const extUrl =
        safeExternalUrl(order.response_data.pdf_url) ||
        safeExternalUrl(order.response_data.udyam_certificate_url) ||
        safeExternalUrl(order.response_data.download_url);
      if (extUrl) {
        body.appendChild(
          el(
            'div',
            { class: 'row' },
            el('a', {
              class: 'btn btn-primary',
              href: extUrl,
              target: '_blank',
              rel: 'noopener noreferrer',
              text: 'Open Certificate / PDF',
            })
          )
        );
      }
      const detailsEl = renderServiceResponseDetails(order.response_data, {
        label: 'Request Details',
        hideMessage: Boolean(order.primeapi_message),
      });
      if (detailsEl) body.appendChild(detailsEl);
    }
    card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function renderForm() {
    const s = state.service;
    const isCallback = s.customFlow === 'manual_callback';
    const isInsurance = s.slug === 'vehicle-insurance-request';
    const isPuc = s.slug === 'vehicle-puc-request';
    const mount = $('svcFormMount');
    const notice = $('svcNoticeBanner');
    const errBanner = $('svcFormErrorBanner');
    clear(mount);
    errBanner.hidden = true;

    if (!state.user) {
      notice.className = 'banner banner-info';
      notice.textContent = 'Sign in to run this service, track history, and view your service audit trail.';
      notice.hidden = false;
      mount.appendChild(
        el(
          'div',
          { class: 'row-between' },
          el('span', { class: 'field-hint', text: s.notes || 'Protected portal service — requires an authenticated account.' }),
          el('a', { class: 'btn btn-primary btn-lg', href: '/', text: 'Sign In to Continue' })
        )
      );
      return;
    }

    if (s.customFlow === 'll_exam') {
      const price = Number(s.retailPriceInr || 0);
      const needsTopup = price > 0 && state.walletBalance < price;

      notice.className = !s.isEnabled
        ? 'banner banner-danger'
        : needsTopup
          ? 'banner banner-warn'
          : 'banner banner-info';
      notice.textContent = !s.isEnabled
        ? s.upstreamAvailable === false
          ? 'This service is temporarily unavailable right now. Please try again in a few minutes.'
          : 'LL Exam Pass service is temporarily paused by the administrator. Please check back soon.'
        : needsTopup
          ? `Wallet balance ${formatInr(state.walletBalance)} is below ${formatInr(price)}. Add money (min ₹500) to submit this order.`
          : 'Submit your LL Exam details below for processing with live status tracking and auto-refund if rejected.';
      notice.hidden = false;

      if (!s.isEnabled) {
        return;
      }

      const appIdInput = el('input', {
        id: 'svcLlAppId',
        class: 'input mono',
        type: 'text',
        inputmode: 'numeric',
        maxlength: '14',
        autocomplete: 'off',
        placeholder: 'e.g. 5368219526',
        required: true,
        onInput: () => {
          appIdInput.value = appIdInput.value.replace(/\s+/g, '');
          appIdErr.hidden = true;
        },
      });
      const dobInput = el('input', {
        id: 'svcLlDob',
        class: 'input mono',
        type: 'text',
        inputmode: 'numeric',
        maxlength: '10',
        autocomplete: 'off',
        placeholder: 'DD/MM/YYYY',
        required: true,
        onInput: () => {
          const d = dobInput.value.replace(/\D/g, '').slice(0, 8);
          if (d.length > 4) dobInput.value = `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`;
          else if (d.length > 2) dobInput.value = `${d.slice(0, 2)}/${d.slice(2)}`;
          else dobInput.value = d;
          dobErr.hidden = true;
        },
      });
      const passInput = el('input', {
        id: 'svcLlPassword',
        class: 'input mono',
        type: 'text',
        maxlength: '12',
        autocomplete: 'off',
        placeholder: 'e.g. AB12CD',
        required: true,
        onInput: () => {
          passInput.value = passInput.value.replace(/\s+/g, '').toUpperCase();
          passErr.hidden = true;
        },
      });
      const stateSelect = el(
        'select',
        { id: 'svcLlState', class: 'select', required: true, onChange: () => { stateErr.hidden = true; } },
        el('option', { value: '', text: 'Select state', selected: true }),
        ...(state.states || []).map((st) => el('option', { value: st, text: st }))
      );

      let photoDataUri = null;
      const previewImg = el('img', { class: 'photo-preview', alt: 'Selected applicant photo preview', hidden: true });
      const photoMeta = el('span', { class: 'field-hint', text: 'Helps the face check pass. Max 15 MB selected (compressed automatically to ≤1.5 MB JPEG).' });
      const clearPhotoBtn = el('button', {
        type: 'button',
        class: 'btn btn-ghost btn-sm',
        text: 'Remove',
        hidden: true,
        onClick: () => {
          photoDataUri = null;
          photoInput.value = '';
          previewImg.hidden = true;
          clearPhotoBtn.hidden = true;
          photoMeta.textContent = 'Helps the face check pass. Max 15 MB selected (compressed automatically to ≤1.5 MB JPEG).';
        },
      });
      const photoInput = el('input', { id: 'svcLlPhoto', type: 'file', accept: 'image/jpeg,image/png' });
      photoInput.addEventListener('change', async (ev) => {
        photoErr.hidden = true;
        const f = ev.target.files?.[0];
        if (!f) {
          photoDataUri = null;
          previewImg.hidden = true;
          clearPhotoBtn.hidden = true;
          return;
        }
        try {
          const compressed = await compressImageForService(f);
          photoDataUri = compressed;
          previewImg.src = compressed;
          previewImg.hidden = false;
          clearPhotoBtn.hidden = false;
          photoMeta.textContent = `Ready: ${f.name} (~${Math.round((compressed.length * 0.75) / 1024)} KB JPEG)`;
        } catch (err) {
          photoDataUri = null;
          ev.target.value = '';
          previewImg.hidden = true;
          clearPhotoBtn.hidden = true;
          photoErr.textContent = err.message;
          photoErr.hidden = false;
        }
      });

      const appIdErr = el('span', { class: 'field-error', hidden: true });
      const dobErr = el('span', { class: 'field-error', hidden: true });
      const passErr = el('span', { class: 'field-error', hidden: true });
      const stateErr = el('span', { class: 'field-error', hidden: true });
      const photoErr = el('span', { class: 'field-error', hidden: true });

      const submitBtn = el('button', {
        type: 'submit',
        class: 'btn btn-primary btn-lg',
        disabled: needsTopup,
        text: needsTopup ? `Insufficient Balance (Need ${formatInr(price)})` : `Pay ${formatInr(price)} & Submit`,
      });

      const llForm = el(
        'form',
        {
          class: 'stack',
          novalidate: true,
          onSubmit: async (ev) => {
            ev.preventDefault();
            errBanner.hidden = true;
            [appIdErr, dobErr, passErr, stateErr, photoErr].forEach((n) => { n.hidden = true; });
            if (!stateSelect.value) {
              stateErr.textContent = 'Select a valid State or Union Territory from the list.';
              stateErr.hidden = false;
              stateSelect.focus();
              return;
            }
            submitBtn.disabled = true;
            try {
              const res = await request('/api/orders', {
                method: 'POST',
                body: {
                  application_id: appIdInput.value.trim(),
                  dob: dobInput.value.trim(),
                  password: passInput.value.trim(),
                  state: stateSelect.value,
                  photo: photoDataUri || null,
                },
              });
              llForm.reset();
              stateSelect.value = '';
              photoDataUri = null;
              previewImg.hidden = true;
              clearPhotoBtn.hidden = true;
              if (typeof res.data.wallet_balance_inr === 'number') {
                state.walletBalance = res.data.wallet_balance_inr;
                $('svcHeaderWalletBalance').textContent = formatInr(state.walletBalance);
              }
              const ord = res.data.order;
              if (res.data.dispatch_error) {
                toast(`Order ${ord.order_code} paid, pending retry: ${res.data.dispatch_error}`, 'warn', 6500);
              } else {
                toast(`Order ${ord.order_code} submitted! ${formatInr(ord.price_charged_inr)} deducted from wallet.`, 'success', 5500);
              }
              const card = $('svcResultCard');
              const body = $('svcResultBody');
              clear(body);
              card.hidden = false;
              $('svcResultSub').textContent = `Order ${ord.order_code} • ${formatIst(ord.created_at)}`;
              clear($('svcResultBadge'));
              $('svcResultBadge').appendChild(statusBadge(ord.order_status));
              body.appendChild(
                el(
                  'div',
                  { class: 'svc-result-kv' },
                  el('span', { class: 'kv-key', text: 'Order Code' }),
                  el('span', { class: 'kv-val mono', text: ord.order_code }),
                  el('span', { class: 'kv-key', text: 'Application Number' }),
                  el('span', { class: 'kv-val mono', text: ord.application_id }),
                  el('span', { class: 'kv-key', text: 'State' }),
                  el('span', { class: 'kv-val', text: ord.state }),
                  el('span', { class: 'kv-key', text: 'Amount Paid' }),
                  el('span', { class: 'kv-val mono', text: formatInr(ord.price_charged_inr) })
                )
              );
              if (ord.primeapi_message) {
                body.appendChild(renderRemarkBox(ord.primeapi_message, { label: 'Status Remark', status: ord.order_status }));
              }
              body.appendChild(
                el('div', { class: 'row' }, el('a', { class: 'btn btn-primary', href: '/?tab=orders', text: 'Track in My Orders →' }))
              );
              await Promise.all([loadServiceStatus(), loadServiceHistory(), loadServiceAudit()]);
            } catch (err) {
              if (err.data && typeof err.data.wallet_balance_inr === 'number') {
                state.walletBalance = err.data.wallet_balance_inr;
                $('svcHeaderWalletBalance').textContent = formatInr(state.walletBalance);
              }
              const errMap = { application_id: appIdErr, dob: dobErr, password: passErr, state: stateErr, photo: photoErr };
              if (err.field && errMap[err.field]) {
                errMap[err.field].textContent = err.message;
                errMap[err.field].hidden = false;
              } else {
                errBanner.textContent = err.message || 'Submission failed.';
                errBanner.hidden = false;
              }
            } finally {
              submitBtn.disabled = false;
            }
          },
        },
        el(
          'div',
          { class: 'form-grid form-grid-2' },
          el(
            'div',
            { class: 'field' },
            el('label', { class: 'field-label', for: 'svcLlAppId', text: 'Application Number *' }),
            appIdInput,
            el('span', { class: 'field-hint', text: '6 to 12 digits from the Sarathi SMS.' }),
            appIdErr
          ),
          el(
            'div',
            { class: 'field' },
            el('label', { class: 'field-label', for: 'svcLlDob', text: 'Date of Birth *' }),
            dobInput,
            el('span', { class: 'field-hint', text: 'Applicant must be at least 16 years old.' }),
            dobErr
          )
        ),
        el(
          'div',
          { class: 'form-grid form-grid-2' },
          el(
            'div',
            { class: 'field' },
            el('label', { class: 'field-label', for: 'svcLlPassword', text: 'LL Test Password (from SMS) *' }),
            passInput,
            el('span', { class: 'field-hint', text: 'Exactly 6 letters/digits (stored encrypted at rest).' }),
            passErr,
            el(
              'a',
              {
                class: 'btn btn-secondary btn-sm ll-reset-pass-btn',
                href: '/services/ll-exam-pass-password-reset',
              },
              svgIcon('M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4', 14),
              el('span', { text: 'Wrong Password / Forgot Password' })
            )
          ),
          el(
            'div',
            { class: 'field' },
            el('label', { class: 'field-label', for: 'svcLlState', text: 'State / Union Territory *' }),
            stateSelect,
            el('span', { class: 'field-hint', text: "Must match the application's registered state." }),
            stateErr
          )
        ),
        el(
          'div',
          { class: 'field' },
          el('label', { class: 'field-label', for: 'svcLlPhoto', text: 'Live Photo (optional — JPG or PNG)' }),
          el(
            'div',
            { class: 'file-drop' },
            previewImg,
            el(
              'div',
              { class: 'stack', style: 'gap:6px;flex:1;min-width:200px;' },
              photoInput,
              photoMeta,
              el(
                'div',
                { class: 'checklist-pills', 'aria-label': 'Photo guidelines' },
                ...['Taken now', 'Face centered', 'Plain background', 'Light smile', 'No filters', 'Not photo of a photo'].map((lbl) =>
                  el('span', { class: 'check-pill', text: lbl })
                )
              )
            ),
            clearPhotoBtn
          ),
          photoErr
        ),
        el('div', { class: 'banner banner-warn' }, el('div', { text: 'Details cannot be edited after submission.' })),
        el(
          'div',
          { class: 'row-between' },
          el('span', { class: 'field-hint mono', text: `Wallet: ${formatInr(state.walletBalance)}` }),
          needsTopup
            ? el('a', { class: 'btn btn-secondary btn-lg', href: '/?tab=wallet', text: 'Add Money' })
            : submitBtn
        )
      );

      mount.appendChild(llForm);
      return;
    }

    if (!s.isEnabled) {
      notice.className = 'banner banner-danger';
      notice.textContent = s.upstreamAvailable === false
        ? 'This service is temporarily unavailable right now. It will be re-enabled automatically once restored.'
        : 'This service is temporarily paused by the administrator.';
      notice.hidden = false;
      return;
    }

    const price = Number(s.retailPriceInr || 0);
    const needsTopup = price > 0 && state.walletBalance < price;

    if (needsTopup) {
      notice.className = 'banner banner-warn';
      notice.textContent = `Wallet balance ${formatInr(state.walletBalance)} is below ${formatInr(price)}. Add money (min ₹500) to run this service.`;
      notice.hidden = false;
    } else if (isCallback) {
      notice.className = 'banner banner-warn';
      notice.textContent =
        s.slug === 'traffic-rto-challan'
          ? "Free to submit: enter Vehicle Number & Mobile Number. We'll manually upload your challan amount & state — then pay from your wallet to download your challan."
          : s.slug === 'vehicle-puc-request'
            ? "We'll contact you within an hour for OTP verification to complete your PUC certificate."
            : "We'll contact you within an hour with quote and payment options.";
      notice.hidden = false;
    } else if (s.fulfillmentMode === 'manual') {
      notice.className = 'banner banner-warn';
      notice.textContent =
        price > 0
          ? `Manual Desk service: ${formatInr(price)} is deducted from your wallet on submission and held while our team processes your order manually. If rejected, the full amount is auto-refunded to your wallet.`
          : 'Manual Desk service: submitted directly to our operations queue for manual fulfillment.';
      notice.hidden = false;
    } else if (s.notes) {
      notice.className = 'banner banner-info';
      notice.textContent = s.notes;
      notice.hidden = false;
    } else {
      notice.hidden = true;
    }

    const fieldRefs = new Map();
    const errRefs = new Map();
    const fileDataMap = new Map();
    const singleField = s.params.length === 1;
    const grid = el('div', { class: singleField ? 'form-grid' : 'form-grid form-grid-2' });

    let updateInsuranceChoices = null;
    let termsCheckbox = null;
    let termsErrEl = null;
    let insuranceHintEl = null;

    const buildRadioGroup = (param, options, metaMap, onSelect) => {
      const hiddenSelect = el(
        'select',
        { id: `svcPage-${param.name}`, class: 'sr-only', tabindex: '-1', 'aria-hidden': 'true' },
        el('option', { value: '', text: `Select ${param.label}` }),
        ...options.map((opt) => el('option', { value: opt, text: opt }))
      );
      const group = el('div', { class: 'choice-grid', role: 'radiogroup', 'aria-label': param.label });
      const cardMap = new Map();

      const syncActive = (val) => {
        hiddenSelect.value = val;
        for (const [opt, obj] of cardMap.entries()) {
          const active = opt === val;
          obj.radio.checked = active;
          obj.label.classList.toggle('is-selected', active);
        }
      };

      for (const opt of options) {
        const meta = metaMap[opt] || { title: opt, sub: '' };
        const radio = el('input', {
          type: 'radio',
          name: `rg-${param.name}`,
          value: opt,
          onChange: () => {
            const er = errRefs.get(param.name);
            if (er) er.hidden = true;
            syncActive(opt);
            if (onSelect) onSelect(opt);
          },
        });
        const label = el(
          'label',
          { class: 'choice-card' },
          radio,
          el(
            'span',
            { class: 'choice-card-text' },
            el('span', { class: 'choice-card-title', text: meta.title }),
            meta.sub ? el('span', { class: 'choice-card-sub', text: meta.sub }) : null
          ),
          el('span', { class: 'choice-radio-dot', 'aria-hidden': 'true' })
        );
        cardMap.set(opt, { radio, label });
        group.appendChild(label);
      }

      return { hiddenSelect, group, cardMap, syncActive };
    };

    for (const p of s.params) {
      const id = `svcPage-${p.name}`;

      if ((isInsurance || isPuc) && p.name === 'terms_accepted') {
        const activeTerms = isPuc ? PUC_TERMS : INSURANCE_TERMS;
        termsErrEl = el('span', { class: 'field-error', hidden: true });
        termsCheckbox = el('input', {
          id,
          type: 'checkbox',
          required: true,
          onChange: () => {
            if (termsErrEl) termsErrEl.hidden = true;
          },
        });
        fieldRefs.set(p.name, termsCheckbox);
        errRefs.set(p.name, termsErrEl);

        const list = el(
          'ol',
          { class: 'terms-list' },
          ...activeTerms.map((termText, idx) =>
            el(
              'li',
              { class: 'terms-item' },
              el('span', { class: 'terms-num', text: String(idx + 1) }),
              el('span', { text: termText })
            )
          )
        );
        grid.appendChild(
          el(
            'div',
            { class: 'terms-panel' },
            el(
              'div',
              { class: 'terms-head' },
              el('span', { class: 'terms-title', text: 'Terms & Disclaimer' }),
              el('span', { class: 'badge badge-info mono', text: `${activeTerms.length} terms` })
            ),
            el('div', { class: 'terms-box', tabindex: '0', 'aria-label': `${isPuc ? 'PUC' : 'Insurance'} Terms and Disclaimer` }, list),
            isPuc
              ? el('div', { class: 'banner banner-warn', role: 'note', style: 'margin:0;font-size:13px;', text: PUC_IMPORTANT_NOTICE })
              : null,
            el(
              'label',
              { class: 'terms-consent', for: id },
              termsCheckbox,
              el('span', { text: p.label })
            ),
            termsErrEl
          )
        );
        continue;
      }

      if (p.type === 'checkbox') {
        const er = el('span', { class: 'field-error', hidden: true });
        const chk = el('input', { id, type: 'checkbox', required: p.required, onChange: () => { er.hidden = true; } });
        fieldRefs.set(p.name, chk);
        errRefs.set(p.name, er);
        grid.appendChild(
          el(
            'div',
            { class: 'field', style: 'grid-column:1 / -1;' },
            el('label', { class: 'terms-consent', for: id }, chk, el('span', { text: p.label })),
            er
          )
        );
        continue;
      }

      let input;
      let fileWrap = null;
      let customFieldBody = null;
      let fieldExtraHint = null;
      let spanFull = p.type === 'textarea' || p.type === 'file';

      if (isInsurance && p.name === 'vehicle_type') {
        spanFull = true;
        const opts = p.options || [];
        const hiddenSelect = el(
          'select',
          { id, class: 'sr-only', tabindex: '-1', 'aria-hidden': 'true' },
          el('option', { value: '', text: 'Select Vehicle Type' }),
          ...opts.map((opt) => el('option', { value: opt, text: opt }))
        );
        const labelSpan = el('span', { class: 'glass-select-label', text: 'Select Vehicle Type' });
        const chevron = svgIcon('M6 9l6 6 6-6', 16);
        chevron.classList.add('glass-select-chevron');
        const trigger = el(
          'button',
          {
            type: 'button',
            class: 'glass-select-trigger',
            'aria-haspopup': 'listbox',
            'aria-expanded': 'false',
            'aria-controls': 'svcVehicleTypeMenu',
            style: 'min-height:44px;',
          },
          labelSpan,
          chevron
        );
        const menu = el('div', {
          id: 'svcVehicleTypeMenu',
          class: 'glass-select-menu',
          role: 'listbox',
          'aria-label': 'Select Vehicle Type',
          hidden: true,
        });
        const picker = el('div', { class: 'glass-select', style: 'width:100%;max-width:100%;' }, hiddenSelect, trigger, menu);
        const optBtnMap = new Map();

        const closeMenu = () => {
          menu.hidden = true;
          trigger.setAttribute('aria-expanded', 'false');
        };

        const syncVehicleType = (val) => {
          hiddenSelect.value = val;
          labelSpan.textContent = val || 'Select Vehicle Type';
          for (const [opt, btn] of optBtnMap.entries()) {
            const active = opt === val;
            btn.classList.toggle('is-selected', active);
            btn.setAttribute('aria-selected', String(active));
            const dot = btn.querySelector('.choice-radio-dot');
            if (dot) dot.classList.toggle('is-dot-on', active);
          }
          const er = errRefs.get(p.name);
          if (er) er.hidden = true;
          if (updateInsuranceChoices) updateInsuranceChoices(val);
        };

        const makeOptBtn = (opt, title, sub, badgeText = null) => {
          const btn = el(
            'button',
            {
              type: 'button',
              class: 'glass-select-option',
              role: 'option',
              'aria-selected': 'false',
              onClick: () => {
                syncVehicleType(opt);
                closeMenu();
              },
            },
            el(
              'span',
              { class: 'glass-select-opt-text' },
              el('span', { class: 'glass-select-opt-name', text: title }),
              sub ? el('span', { class: 'glass-select-opt-sub', text: sub }) : null
            ),
            el(
              'span',
              { class: 'row', style: 'gap:8px;flex-shrink:0;flex-wrap:nowrap;' },
              badgeText ? el('span', { class: 'badge badge-warn', text: badgeText }) : null,
              el('span', { class: 'choice-radio-dot', 'aria-hidden': 'true' })
            )
          );
          optBtnMap.set(opt, btn);
          return btn;
        };

        menu.appendChild(makeOptBtn('', 'Select Vehicle Type', null));
        for (const opt of opts) {
          const is2W = TWO_WHEELER_TYPES.has(opt);
          menu.appendChild(
            makeOptBtn(opt, opt, is2W ? '2W · 3rd Party only' : 'All plans available', is2W ? '3rd Party only' : null)
          );
        }

        trigger.addEventListener('click', (e) => {
          e.stopPropagation();
          const opening = menu.hidden;
          menu.hidden = !opening;
          trigger.setAttribute('aria-expanded', String(opening));
        });
        document.addEventListener('click', (e) => {
          if (!menu.hidden && !picker.contains(e.target)) closeMenu();
        });
        document.addEventListener('keydown', (e) => {
          if (e.key === 'Escape' && !menu.hidden) {
            closeMenu();
            trigger.focus();
          }
        });

        input = hiddenSelect;
        customFieldBody = picker;
      } else if (isInsurance && p.name === 'insurance_type') {
        spanFull = true;
        const rg = buildRadioGroup(p, p.options || [], INSURANCE_TYPE_META, null);
        input = rg.hiddenSelect;
        customFieldBody = el('div', { class: 'stack', style: 'gap:8px;' }, rg.hiddenSelect, rg.group);
        insuranceHintEl = el('span', { class: 'field-hint', text: 'Select a vehicle type first to view available insurance plans.' });
        fieldExtraHint = insuranceHintEl;
        updateInsuranceChoices = (vehicleType) => {
          const nonGuar = rg.cardMap.get('Non Guaranteed');
          const is2W = TWO_WHEELER_TYPES.has(vehicleType);
          if (nonGuar) {
            nonGuar.label.hidden = is2W;
            nonGuar.radio.disabled = is2W;
          }
          if (is2W) {
            rg.syncActive('3rd Party');
            insuranceHintEl.textContent = `Only 3rd Party insurance is available for ${vehicleType} (Non Guaranteed excluded).`;
          } else if (vehicleType) {
            if (!rg.hiddenSelect.value) rg.syncActive('3rd Party');
            insuranceHintEl.textContent = `All insurance services (3rd Party & Non Guaranteed) are available for ${vehicleType}.`;
          } else {
            insuranceHintEl.textContent = 'Select a vehicle type first (2W: 3rd Party only; Car & others: all plans).';
          }
        };
        updateInsuranceChoices('');
      } else if (p.type === 'multi_state' && Array.isArray(p.options)) {
        spanFull = true;
        const selectedSet = new Set();
        const optionMap = new Map();
        const searchEl = el('input', {
          id,
          type: 'search',
          class: 'input',
          placeholder: 'Search states (e.g. West Bengal, Delhi)…',
          'aria-label': `Filter ${p.label}`,
          style: 'min-height:38px;padding:7px 11px;font-size:13px;',
        });
        const countEl = el('span', { class: 'mono', style: 'font-weight:700;', text: 'None selected (pick at least 1)' });
        const chipsEl = el('div', { class: 'state-chips-inline', style: 'justify-content:flex-start;' });
        const clearBtn = el('button', {
          type: 'button',
          class: 'btn btn-ghost btn-sm',
          text: 'Clear all',
          hidden: true,
          onClick: () => {
            selectedSet.clear();
            for (const obj of optionMap.values()) {
              obj.checkbox.checked = false;
              obj.label.classList.remove('is-checked');
            }
            syncSummary();
          },
        });
        const syncSummary = () => {
          const chosen = Array.from(selectedSet);
          countEl.textContent = chosen.length
            ? `${chosen.length} state${chosen.length === 1 ? '' : 's'} selected`
            : 'None selected (pick at least 1)';
          clearBtn.hidden = chosen.length === 0;
          clear(chipsEl);
          for (const st of chosen) {
            chipsEl.appendChild(el('span', { class: 'state-chip', text: st }));
          }
        };
        const listEl = el('div', { class: 'state-multi-list', role: 'group', 'aria-label': p.label });
        for (const st of p.options) {
          const checkbox = el('input', {
            type: 'checkbox',
            value: st,
            onChange: () => {
              const er = errRefs.get(p.name);
              if (er) er.hidden = true;
              if (checkbox.checked) selectedSet.add(st);
              else selectedSet.delete(st);
              label.classList.toggle('is-checked', checkbox.checked);
              syncSummary();
            },
          });
          const label = el('label', { class: 'state-multi-option' }, checkbox, el('span', { text: st }));
          optionMap.set(st, { checkbox, label });
          listEl.appendChild(label);
        }
        searchEl.addEventListener('input', () => {
          const q = searchEl.value.trim().toLowerCase();
          for (const [st, obj] of optionMap.entries()) {
            obj.label.hidden = Boolean(q && !st.toLowerCase().includes(q));
          }
        });
        input = { getValues: () => Array.from(selectedSet), focus: () => searchEl.focus() };
        customFieldBody = el(
          'div',
          { class: 'state-multi-box' },
          searchEl,
          listEl,
          el('div', { class: 'state-multi-summary' }, countEl, clearBtn),
          chipsEl
        );
      } else if (p.type === 'select' && Array.isArray(p.options)) {
        input = el(
          'select',
          { id, class: 'select', required: p.required },
          el('option', { value: '', text: p.name === 'state' ? 'Select state' : `Select ${p.label}` }),
          ...p.options.map((opt) => el('option', { value: opt, text: (p.optionLabels && p.optionLabels[opt]) || opt }))
        );
      } else if (p.type === 'textarea') {
        input = el('textarea', {
          id,
          class: 'textarea',
          placeholder: p.placeholder || '',
          maxlength: p.maxLength || 400,
          required: p.required,
        });
      } else if (p.type === 'file') {
        const allowPdf = p.name === 'rc_document' || (p.accept && p.accept.includes('pdf'));
        const maxBytes = p.maxBytes || 15 * 1024 * 1024;
        const maxMb = Math.round(maxBytes / (1024 * 1024));
        const defaultHint = allowPdf
          ? `PDF, JPG, or PNG · max ${maxMb} MB. Upload your vehicle Registration Certificate.`
          : 'JPG or PNG, max 15 MB selected (compressed automatically to ≤1.5 MB JPEG).';

        const previewImg = el('img', { class: 'photo-preview', alt: `${p.label} preview`, hidden: true });
        const pdfBadge = el('span', { class: 'file-badge-pdf', text: 'PDF', hidden: true });
        const metaEl = el('span', { class: 'field-hint', text: defaultHint });
        const clearBtn = el('button', {
          type: 'button',
          class: 'btn btn-ghost btn-sm',
          text: 'Remove',
          hidden: true,
          onClick: () => {
            fileDataMap.delete(p.name);
            input.value = '';
            previewImg.hidden = true;
            pdfBadge.hidden = true;
            clearBtn.hidden = true;
            metaEl.textContent = defaultHint;
          },
        });
        input = el('input', {
          id,
          type: 'file',
          accept: p.accept || 'image/jpeg,image/png',
          required: p.required,
        });
        input.addEventListener('change', async (e) => {
          const er = errRefs.get(p.name);
          if (er) er.hidden = true;
          const file = e.target.files?.[0];
          if (!file) {
            fileDataMap.delete(p.name);
            previewImg.hidden = true;
            pdfBadge.hidden = true;
            clearBtn.hidden = true;
            metaEl.textContent = defaultHint;
            return;
          }
          try {
            const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
            if (isPdf) {
              if (!allowPdf) throw new Error('Select a JPG or PNG image.');
              if (file.size < 10) throw new Error('PDF file is empty.');
              if (file.size > maxBytes) throw new Error(`PDF exceeds ${maxMb} MB limit.`);
              const dataUri = await readFileAsDataUri(file);
              fileDataMap.set(p.name, dataUri);
              previewImg.hidden = true;
              pdfBadge.hidden = false;
              clearBtn.hidden = false;
              metaEl.textContent = `Ready: ${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB PDF)`;
            } else {
              if (allowPdf && file.size > maxBytes) throw new Error(`Image exceeds ${maxMb} MB limit.`);
              const compressed = await compressImageForService(file);
              fileDataMap.set(p.name, compressed);
              pdfBadge.hidden = true;
              previewImg.src = compressed;
              previewImg.hidden = false;
              clearBtn.hidden = false;
              metaEl.textContent = `Ready: ${file.name} (~${Math.round((compressed.length * 0.75) / 1024)} KB JPEG)`;
            }
          } catch (err) {
            fileDataMap.delete(p.name);
            e.target.value = '';
            previewImg.hidden = true;
            pdfBadge.hidden = true;
            clearBtn.hidden = true;
            if (er) {
              er.textContent = err.message;
              er.hidden = false;
            }
          }
        });
        fileWrap = el(
          'div',
          { class: 'file-drop' },
          pdfBadge,
          previewImg,
          el('div', { class: 'stack', style: 'gap:6px;flex:1;min-width:200px;' }, input, metaEl),
          clearBtn
        );
      } else {
        const isNumericId = p.name === 'aadhaar_number' || p.name === 'mobile_number' || p.name === 'mobile' || p.name === 'application_id';
        const isUpperCode = p.name === 'pan_number' || p.name === 'pan' || p.name === 'vehicle_number' || p.name === 'rc_number';
        input = el('input', {
          id,
          class: `input${p.sensitive || p.type === 'number' || isNumericId || isUpperCode ? ' mono' : ''}`,
          type: p.type === 'number' ? 'number' : 'text',
          inputmode: isNumericId ? 'numeric' : undefined,
          autocomplete: 'off',
          placeholder: p.placeholder || '',
          maxlength: p.name === 'aadhaar_number' ? 14 : p.name === 'pan_number' ? 10 : p.maxLength || 120,
          required: p.required,
          onInput: isUpperCode
            ? () => {
                const start = input.selectionStart;
                const end = input.selectionEnd;
                input.value = input.value.toUpperCase();
                if (typeof start === 'number' && typeof end === 'number') {
                  input.setSelectionRange(start, end);
                }
              }
            : null,
        });
      }

      const er = el('span', { class: 'field-error', hidden: true });
      fieldRefs.set(p.name, input);
      errRefs.set(p.name, er);
      grid.appendChild(
        el(
          'div',
          { class: 'field', style: spanFull ? 'grid-column:1 / -1;' : '' },
          el('label', { class: 'field-label', for: id, text: `${p.label}${p.required && p.name !== 'card_type' ? ' *' : ''}` }),
          customFieldBody || fileWrap || input,
          fieldExtraHint,
          er
        )
      );
    }

    const submitBtn = el('button', {
      type: 'submit',
      class: 'btn btn-primary btn-lg',
      disabled: needsTopup,
      text: needsTopup
        ? `Insufficient Balance (Need ${formatInr(price)})`
        : isPuc
          ? `Pay ${formatInr(price > 0 ? price : 120)}`
          : isCallback
            ? price > 0
              ? `Pay ${formatInr(price)} & Request Callback`
              : isInsurance
                ? 'Submit Application'
                : s.slug === 'traffic-rto-challan'
                  ? 'Submit Challan Request'
                  : "Request Insurance (We'll contact within 1 hour)"
            : s.fulfillmentMode === 'manual'
              ? price > 0
                ? `Pay ${formatInr(price)} & Submit for Manual Processing`
                : 'Submit Manual Request'
              : price > 0
                ? `Pay ${formatInr(price)} & Submit`
                : 'Run Free Service Check',
    });

    const footerRight = needsTopup
      ? el('a', { class: 'btn btn-secondary btn-lg', href: '/?tab=wallet', text: 'Add Money' })
      : isPuc
        ? el(
            'div',
            { class: 'stack', style: 'gap:4px;align-items:flex-end;' },
            submitBtn,
            el('span', { class: 'field-hint', text: "We'll contact within 1 hour" })
          )
        : submitBtn;

    const footerActions = el(
      'div',
      { class: 'row-between', style: isPuc ? 'align-items:flex-start;' : '' },
      el('span', { class: 'field-hint mono', text: `Wallet: ${formatInr(state.walletBalance)}` }),
      footerRight
    );

    const rcHelperCard = isInsurance
      ? el(
          'div',
          { class: 'rc-helper-card' },
          el(
            'div',
            { class: 'rc-helper-copy' },
            el('span', { class: 'rc-helper-icon', 'aria-hidden': 'true' }, svgIcon(['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z', 'M14 2v6h6M8 13h8M8 17h5'], 18)),
            el(
              'div',
              {},
              el('div', { class: 'rc-helper-title', text: "Don't have RC? No worries — download from here." }),
              el('div', { class: 'rc-helper-sub', text: 'Get your Vehicle RC PDF (HD) instantly before submitting.' })
            )
          ),
          el('a', { class: 'btn btn-secondary btn-sm', href: '/services/rc-hd-pdf', text: 'Download RC PDF →' })
        )
      : null;

    const form = el(
      'form',
      {
        class: 'stack',
        onSubmit: async (e) => {
          e.preventDefault();
          errBanner.hidden = true;
          for (const er of errRefs.values()) er.hidden = true;

          const params = {};
          for (const p of s.params) {
            if (p.type === 'file') {
              if (fileDataMap.has(p.name)) params[p.name] = fileDataMap.get(p.name);
            } else if (p.type === 'checkbox') {
              params[p.name] = Boolean(fieldRefs.get(p.name).checked);
            } else if (p.type === 'multi_state') {
              const vals = fieldRefs.get(p.name).getValues();
              if (p.required && !vals.length) {
                const er = errRefs.get(p.name);
                if (er) {
                  er.textContent = 'Select at least one Indian State or Union Territory.';
                  er.hidden = false;
                }
                fieldRefs.get(p.name).focus();
                return;
              }
              if (vals.length) params[p.name] = vals;
            } else {
              const val = String(fieldRefs.get(p.name).value || '').trim();
              if (val !== '') params[p.name] = val;
            }
          }

          if ((isInsurance || isPuc) && !params.terms_accepted && termsErrEl) {
            termsErrEl.textContent = 'Please read and accept the Terms & Disclaimer to continue.';
            termsErrEl.hidden = false;
            if (termsCheckbox) termsCheckbox.focus();
            return;
          }

          submitBtn.disabled = true;
          try {
            const res = await request(`/api/services/${encodeURIComponent(s.slug)}/execute`, {
              method: 'POST',
              body: { params },
            });
            if (typeof res.data.wallet_balance_inr === 'number') {
              state.walletBalance = res.data.wallet_balance_inr;
              $('svcHeaderWalletBalance').textContent = formatInr(state.walletBalance);
            }
            toast(
              s.slug === 'traffic-rto-challan'
                ? "Request pending! We'll upload your challan amount & state shortly."
                : isCallback
                  ? "Request submitted! We'll contact you within an hour."
                  : s.fulfillmentMode === 'manual'
                    ? 'Order queued for manual processing! Track status below.'
                    : `${s.name} completed!`,
              'success',
              5000
            );
            renderResult(res.data.order);
            await Promise.all([loadServiceStatus(), loadServiceHistory(), loadServiceAudit()]);
          } catch (err) {
            if (err.data && typeof err.data.wallet_balance_inr === 'number') {
              state.walletBalance = err.data.wallet_balance_inr;
              $('svcHeaderWalletBalance').textContent = formatInr(state.walletBalance);
            }
            if (err.field && errRefs.has(err.field)) {
              const er = errRefs.get(err.field);
              er.textContent = err.message;
              er.hidden = false;
            } else {
              errBanner.textContent = err.message || 'Execution failed.';
              errBanner.hidden = false;
            }
            await Promise.all([loadServiceStatus(), loadServiceHistory(), loadServiceAudit()]);
          } finally {
            submitBtn.disabled = false;
          }
        },
      },
      grid,
      footerActions,
      rcHelperCard
    );

    mount.appendChild(form);
  }

  async function loadServiceStatus() {
    if (!state.user || !state.service) return;
    try {
      const res = await request(`/api/services/${encodeURIComponent(state.service.slug)}/status`);
      const d = res.data || {};
      const sec = $('svcStatusSection');
      if (sec) sec.hidden = false;
      const animate = window.SDMotion && window.SDMotion.animateNumber;
      const setInt = (id, val) => {
        const node = $(id);
        if (!node) return;
        if (animate) animate(node, Number(val || 0), { formatter: (v) => String(Math.round(v)), durationMs: 260 });
        else node.textContent = String(Number(val || 0));
      };
      setInt('svcStatPending', d.pending);
      setInt('svcStatProcessing', d.processing);
      setInt('svcStatApproved', d.approved);
      setInt('svcStatRejected', d.rejected);
      state.statusCounts = {
        pending: Number(d.pending || 0),
        processing: Number(d.processing || 0),
        approved: Number(d.approved || 0),
        rejected: Number(d.rejected || 0),
        total: Number(d.total || 0),
      };
      const pillAll = $('svcPillAll');
      const pillP = $('svcPillPending');
      const pillPr = $('svcPillProcessing');
      const pillA = $('svcPillApproved');
      const pillR = $('svcPillRejected');
      if (pillAll) pillAll.textContent = String(state.statusCounts.total);
      if (pillP) pillP.textContent = String(state.statusCounts.pending);
      if (pillPr) pillPr.textContent = String(state.statusCounts.processing);
      if (pillA) pillA.textContent = String(state.statusCounts.approved);
      if (pillR) pillR.textContent = String(state.statusCounts.rejected);
      const meta = $('svcStatusMeta');
      if (meta) {
        meta.textContent = d.last_synced_at
          ? `Last updated: ${formatIst(d.last_synced_at)} · ${Number(d.total || 0)} total · Live (15s)`
          : `Live status breakdown for your account · ${Number(d.total || 0)} total · Live (15s)`;
      }
    } catch {
      // Quiet fallback.
    }
  }

  async function loadServiceHistory() {
    if (!state.user || !state.service) return;
    try {
      const isLlSlug = state.service.slug === 'll-exam-pass';
      const f = state.statusFilter && state.statusFilter !== 'ALL'
        ? isLlSlug
          ? `?status=${encodeURIComponent(state.statusFilter)}`
          : `&status=${encodeURIComponent(state.statusFilter)}`
        : '';
      const res = isLlSlug
        ? await request(`/api/orders${f}`)
        : await request(`/api/services/orders?slug=${encodeURIComponent(state.service.slug)}${f}`);
      const rows = res.data.orders || [];
      const card = $('svcHistoryCard');
      const container = $('svcHistoryContainer');
      clear(container);
      card.hidden = false;
      syncServiceFilterUI();
      if (!rows.length) {
        if (state.statusFilter && state.statusFilter !== 'ALL') {
          const emptyMap = {
            GROUP_PENDING: {
              tone: 'pending',
              title: isLlSlug ? 'No pending orders' : 'No pending requests',
              iconPaths: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 6v6l4 2'],
            },
            GROUP_PROCESSING: {
              tone: 'processing',
              title: isLlSlug ? 'No processing orders' : 'No processing requests',
              iconPaths: ['M21 12a9 9 0 1 1-6.219-8.56', 'M12 8v4l2.5 1.5'],
            },
            GROUP_APPROVED: {
              tone: 'approved',
              title: isLlSlug ? 'No approved orders' : 'No approved requests',
              iconPaths: ['M22 11.08V12a10 10 0 1 1-5.93-9.14', 'M22 4L12 14.01l-3-3'],
            },
            GROUP_REJECTED: {
              tone: 'rejected',
              title: isLlSlug ? 'No rejected orders' : 'No rejected requests',
              iconPaths: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M15 9l-6 6M9 9l6 6'],
            },
          };
          const spec = emptyMap[state.statusFilter] || {
            tone: 'neutral',
            title: 'No matching requests',
            iconPaths: ['M11 3a8 8 0 1 0 0 16 8 8 0 0 0 0-16z', 'M21 21l-4.35-4.35'],
          };
          container.appendChild(
            renderEmptyState({
              iconPaths: spec.iconPaths,
              tone: spec.tone,
              title: spec.title,
              description: 'Nothing matches this status right now. Live updates refresh every 15 seconds.',
              ctaLabel: isLlSlug ? 'Show All Orders' : 'Show All Runs',
              ctaVariant: 'secondary',
              onCta: () => setServiceStatusFilter('ALL'),
            })
          );
        } else {
          container.appendChild(
            renderEmptyState({
              iconPaths: ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z', 'M14 2v6h6'],
              title: isLlSlug ? 'No orders yet' : 'No requests yet',
              description: 'Submit the form above to start tracking requests for this service.',
            })
          );
        }
        return;
      }

      if (isLlSlug) {
        const wrap = el('div', { class: 'table-wrap' });
        const tbl = el('table');
        tbl.appendChild(el('thead', {}, el('tr', {}, ['Order', 'Application', 'Amount', 'Status', 'Action'].map((h) => el('th', { text: h })))));
        const tbody = el('tbody');
        state.historyRows = rows;
        const histPreview = sliceForPreview(rows, { expanded: state.historyExpanded, limit: 5 });
        for (const o of histPreview.visible) {
          const isRejected = o.order_status === 'REJECTED';
          const canDownloadProof = (o.order_status === 'COMPLETED' || isRejected) && o.screenshot_available;
          const remark = o.payment_reject_reason || o.primeapi_remark || o.primeapi_message || '';
          const statusCol = el(
            'div',
            { class: 'stack', style: 'gap:4px;' },
            el('div', { class: 'row', style: 'gap:6px;align-items:center;' }, statusBadge(o.order_status)),
            o.order_status === 'PROCESSING'
              ? renderLiveProgress({ label: 'Auto-updating live', compact: true })
              : null,
            remark ? el('span', { class: 'cell-sub', style: 'max-width:260px;', text: remark }) : null
          );
          const actCol = el(
            'div',
            { class: 'cell-actions' },
            canDownloadProof
              ? el('a', {
                  class: isRejected ? 'btn btn-secondary btn-sm' : 'btn btn-primary btn-sm',
                  href: `/api/orders/${o.id}/screenshot?download=1`,
                  download: `${o.order_code}-${isRejected ? 'status-card' : 'screenshot'}`,
                  text: isRejected ? 'Status Card' : 'Screenshot',
                })
              : null,
            el('a', { class: 'btn btn-ghost btn-sm', href: '/?tab=orders', text: 'Details' })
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
                  el('span', { class: 'mono', style: 'font-weight:700;', text: o.order_code }),
                  el('span', { class: 'cell-sub mono', text: formatIst(o.created_at) })
                )
              ),
              el('td', {}, renderInputChips('', [['Application', o.application_id], ['DOB', o.dob], ['State', o.state]])),
              el('td', { class: 'mono', style: 'font-weight:600;white-space:nowrap;', text: formatInr(o.price_charged_inr) }),
              el('td', {}, statusCol),
              el('td', {}, actCol)
            )
          );
        }
        tbl.appendChild(tbody);
        wrap.appendChild(tbl);
        enableMobileCards(wrap);
        container.appendChild(wrap);
        const histFooter = histPreview.hasMore
          ? renderViewAllFooter({
              total: histPreview.total,
              visibleCount: histPreview.visible.length,
              expanded: state.historyExpanded,
              label: 'orders',
              scrollTarget: card,
              onToggle: (next) => {
                state.historyExpanded = next;
                loadServiceHistory();
              },
            })
          : null;
        if (histFooter) container.appendChild(histFooter);
        return;
      }
      const wrap = el('div', { class: 'table-wrap' });
      const tbl = el('table');
      tbl.appendChild(el('thead', {}, el('tr', {}, ['Code', 'Input', 'Amount', 'Status', 'Action'].map((h) => el('th', { text: h })))));
      const tbody = el('tbody');
      state.historyRows = rows;
      const histPreview = sliceForPreview(rows, { expanded: state.historyExpanded, limit: 5 });
      for (const o of histPreview.visible) {
        const isChallan = o.service_slug === 'traffic-rto-challan';
        const isChallanUnpaid = isChallan && !o.paid;
        const isChallanReadyToPay = isChallanUnpaid && o.challan_stage === 'AWAITING_PAYMENT' && o.status === 'PENDING';
        const statusGroup = el('div', { class: 'row', style: 'gap:8px;flex-wrap:wrap;align-items:center;' });
        if (isChallanReadyToPay) {
          const payAmt = Number(
            o.total_amount_inr !== null && o.total_amount_inr !== undefined
              ? o.total_amount_inr
              : o.price_charged_inr || 0
          );
          if (Number(state.walletBalance || 0) >= payAmt) {
            const payBtn = el('button', {
              type: 'button',
              class: 'btn btn-download-success btn-sm',
              text: `Pay ${formatInr(payAmt)}`,
              onClick: async () => {
                payBtn.disabled = true;
                try {
                  const payRes = await request(`/api/services/orders/${o.id}/pay-challan`, { method: 'POST' });
                  if (typeof payRes.data.wallet_balance_inr === 'number') {
                    state.walletBalance = payRes.data.wallet_balance_inr;
                    $('svcHeaderWalletBalance').textContent = formatInr(state.walletBalance);
                  }
                  toast(`Challan payment of ${formatInr(payAmt)} successful!`, 'success', 5000);
                  renderResult(payRes.data.order);
                  await Promise.all([loadServiceStatus(), loadServiceHistory(), loadServiceAudit()]);
                } catch (err) {
                  toast(err.message || 'Payment failed.', 'danger', 5500);
                  payBtn.disabled = false;
                }
              },
            });
            statusGroup.appendChild(payBtn);
          } else {
            statusGroup.appendChild(
              el('a', { class: 'btn btn-primary btn-sm', href: '/?tab=wallet', text: 'Top Up to Pay' })
            );
          }
        } else if (o.has_file && !isChallanUnpaid && (!isChallan || o.file_mime === 'application/pdf')) {
          statusGroup.appendChild(
            el('a', {
              class: 'btn btn-download-success btn-sm',
              href: `/api/services/orders/${o.id}/file?download=1`,
              download: `${o.order_code}${o.file_mime === 'application/pdf' ? '.pdf' : ''}`,
              text: o.file_mime === 'application/pdf' ? 'Download PDF' : 'Download',
            })
          );
        } else if (o.response_data && typeof o.response_data === 'object') {
          for (const k of ['pdf_url', 'udyam_certificate_url', 'download_url']) {
            if (typeof o.response_data[k] !== 'string') continue;
            try {
              const u = new URL(o.response_data[k]);
              if (u.protocol === 'https:') {
                statusGroup.appendChild(
                  el('a', {
                    class: 'btn btn-download-success btn-sm',
                    href: u.toString(),
                    target: '_blank',
                    rel: 'noopener noreferrer',
                    text: 'Download',
                  })
                );
                break;
              }
            } catch {
              // Ignore malformed URL.
            }
          }
        }
        statusGroup.appendChild(statusBadge(o.status));
        const actions = el('div', { class: 'cell-actions' });
        if (isChallan && o.has_preview) {
          actions.appendChild(
            el('a', {
              class: 'btn btn-secondary btn-sm',
              href: `/api/services/orders/${o.id}/challan-preview`,
              target: '_blank',
              rel: 'noopener noreferrer',
              text: 'View Proof',
            })
          );
        }
        actions.appendChild(el('button', { type: 'button', class: 'btn btn-secondary btn-sm', text: 'View', onClick: () => renderResult(o) }));
        const hasStatesInSummary = /(?:^|[•·]\s*)states=/i.test(String(o.request_summary || ''));
        const inputCell = el(
          'td',
          {},
          renderInputChips(
            o.request_summary,
            isChallan && o.challan_state && !hasStatesInSummary ? [['Challan State', o.challan_state]] : []
          )
        );
        const amountText = isChallan && o.challan_stage === 'AWAITING_QUOTE'
          ? 'Pending Quote'
          : formatPrice(isChallan ? (o.total_amount_inr ?? o.price_charged_inr) : o.price_charged_inr, state.service.customFlow === 'manual_callback');
        const amountCell = isChallan && o.challan_stage !== 'AWAITING_QUOTE' && o.challan_amount_inr !== null
          ? el(
              'td',
              {},
              el(
                'div',
                { class: 'cell-stack' },
                el('span', { class: 'mono', style: 'font-weight:700;white-space:nowrap;', text: amountText }),
                el('span', { class: 'cell-sub mono', style: 'white-space:nowrap;', text: `Challan ${formatInr(o.challan_amount_inr)} + Service ${formatInr(o.service_charge_inr || 0)}` })
              )
            )
          : el('td', { class: 'mono', style: 'font-weight:500;white-space:nowrap;', text: amountText });
        tbody.appendChild(
          el(
            'tr',
            {},
            el('td', { class: 'mono', style: 'font-weight:700;white-space:nowrap;', text: o.order_code }),
            inputCell,
            amountCell,
            el('td', {}, statusGroup),
            el('td', {}, actions)
          )
        );
      }
      tbl.appendChild(tbody);
      wrap.appendChild(tbl);
      enableMobileCards(wrap);
      container.appendChild(wrap);
      const histFooter = histPreview.hasMore
        ? renderViewAllFooter({
            total: histPreview.total,
            visibleCount: histPreview.visible.length,
            expanded: state.historyExpanded,
            label: 'runs',
            scrollTarget: $('svcHistoryCard'),
            onToggle: (next) => {
              state.historyExpanded = next;
              loadServiceHistory();
            },
          })
        : null;
      if (histFooter) container.appendChild(histFooter);
    } catch {
      // Quiet fallback.
    }
  }

  async function loadServiceAudit() {
    if (!state.user || !state.service) return;
    try {
      const res = await request(`/api/services/${encodeURIComponent(state.service.slug)}/audit`);
      const logs = res.data.logs || [];
      const summary = res.data.summary || { total_events: 0 };
      const card = $('svcAuditCard');
      const container = $('svcAuditContainer');
      clear(container);
      card.hidden = false;
      $('svcAuditStats').textContent = `${summary.total_events} event${summary.total_events === 1 ? '' : 's'}${summary.avg_duration_ms !== null && summary.avg_duration_ms !== undefined ? ` · avg ${summary.avg_duration_ms}ms` : ''}`;

      if (!logs.length) {
        container.appendChild(el('p', { class: 'field-hint', text: 'No audit events recorded for this service yet.' }));
        return;
      }
      const wrap = el('div', { class: 'table-wrap' });
      const tbl = el('table');
      tbl.appendChild(el('thead', {}, el('tr', {}, ['Time (IST)', 'Event', 'Order', 'Latency', 'Status', 'Summary'].map((h) => el('th', { text: h })))));
      const tbody = el('tbody');
      state.auditLogs = logs;
      const auditPreview = sliceForPreview(logs, { expanded: state.auditExpanded, limit: 5 });
      for (const l of auditPreview.visible) {
        const ms = l.duration_ms !== null && l.duration_ms !== undefined ? Number(l.duration_ms) : null;
        const latencyTone = ms === null ? '' : ms < 250 ? ' is-fast' : ms < 1000 ? ' is-mid' : ' is-slow';
        const summaryStr = String(l.summary_safe || '').trim();
        const summaryNode = summaryStr && summaryStr.includes('=')
          ? el('td', {}, renderInputChips(summaryStr))
          : el('td', { class: 'cell-sub meta-cell', text: summaryStr || '—' });
        tbody.appendChild(
          el(
            'tr',
            {},
            el('td', { class: 'mono cell-sub ts-cell', text: formatIst(l.created_at) }),
            el('td', {}, el('span', { class: 'audit-event-pill mono', text: String(l.event || '').replace(/_/g, ' ') })),
            el(
              'td',
              {
                class: l.order_code ? 'mono' : 'mono cell-sub',
                style: l.order_code ? 'font-weight:700;white-space:nowrap;' : 'white-space:nowrap;',
                text: l.order_code || '—',
              }
            ),
            el(
              'td',
              {},
              ms !== null && Number.isFinite(ms)
                ? el('span', { class: `latency-pill mono${latencyTone}`, text: `${ms} ms` })
                : el('span', { class: 'cell-sub', text: '—' })
            ),
            el('td', {}, el('span', { class: `badge ${AUDIT_TONE[l.status] || ''}`, text: l.status })),
            summaryNode
          )
        );
      }
      tbl.appendChild(tbody);
      wrap.appendChild(tbl);
      enableMobileCards(wrap);
      container.appendChild(wrap);
      const auditFooter = auditPreview.hasMore
        ? renderViewAllFooter({
            total: auditPreview.total,
            visibleCount: auditPreview.visible.length,
            expanded: state.auditExpanded,
            label: 'events',
            scrollTarget: $('svcAuditCard'),
            onToggle: (next) => {
              state.auditExpanded = next;
              loadServiceAudit();
            },
          })
        : null;
      if (auditFooter) container.appendChild(auditFooter);
    } catch {
      // Quiet fallback.
    }
  }

  function renderRelated() {
    if (!state.category || !state.service) return;
    const siblings = state.category.services.filter((s) => s.slug !== state.service.slug);
    if (!siblings.length) return;
    const sec = $('svcRelatedSection');
    const grid = $('svcRelatedGrid');
    clear(grid);
    sec.hidden = false;
    for (const s of siblings) {
      const tMeta = TYPE_BADGES[s.responseType] || TYPE_BADGES.json;
      grid.appendChild(
        el(
          'a',
          {
            class: 'subsvc-card',
            href: `/services/${encodeURIComponent(s.slug)}`,
          },
          el(
            'div',
            { class: 'stack', style: 'gap:6px;' },
            el('div', { class: 'subsvc-head' }, el('div', { class: 'subsvc-title', text: s.name }), el('span', { class: `badge ${tMeta.cls}`, text: tMeta.label })),
            el('div', { class: 'subsvc-desc', text: s.shortDesc })
          ),
          el(
            'div',
            { class: 'subsvc-foot' },
            el('span', { class: `subsvc-price${Number(s.retailPriceInr) <= 0 ? ' is-free' : ''}`, text: formatPrice(s.retailPriceInr, s.customFlow === 'manual_callback') }),
            el('span', { class: 'subsvc-arrow', 'aria-hidden': 'true', text: '→' })
          )
        )
      );
    }
  }

  document.addEventListener('DOMContentLoaded', async () => {
    const slug = getSlugFromPath();
    if (!slug) {
      $('svcLoading').hidden = true;
      $('svcNotFound').hidden = false;
      return;
    }

    try {
      const [meRes, catData, cfgRes] = await Promise.all([
        request('/api/auth/me'),
        window.SDServicesNav && typeof window.SDServicesNav.fetchCatalogOnce === 'function'
          ? window.SDServicesNav.fetchCatalogOnce()
          : request('/api/services/catalog').then((r) => r.data),
        request('/api/config').catch(() => ({ data: { states: [] } })),
      ]);
      state.states = Array.isArray(cfgRes?.data?.states) ? cfgRes.data.states : [];

      if (meRes.data?.authenticated) {
        setCsrfToken(meRes.data.csrf_token);
        state.user = meRes.data.user;
        state.walletBalance = Number(state.user.wallet_balance_inr || 0);
        $('svcHeaderWalletPill').hidden = false;
        $('svcHeaderWalletBalance').textContent = formatInr(state.walletBalance);
        $('svcSignInLink').hidden = true;
        const logoutBtn = $('svcLogoutBtn');
        if (logoutBtn) {
          logoutBtn.hidden = false;
          logoutBtn.addEventListener('click', async () => {
            logoutBtn.disabled = true;
            try {
              await request('/api/auth/logout', { method: 'POST' });
            } catch {
              // Redirect cleanly even if session already expired.
            }
            setCsrfToken(null);
            window.location.href = '/';
          });
        }
        if (window.SDServicesNav) window.SDServicesNav.setUser(state.user);
      } else {
        $('svcSignInLink').hidden = false;
        if (window.SDServicesNav) window.SDServicesNav.setUser(null);
      }

      const categories = (catData && catData.categories) || [];
      for (const cat of categories) {
        const found = cat.services.find((s) => s.slug === slug);
        if (found) {
          state.category = cat;
          state.service = found;
          break;
        }
      }

      $('svcLoading').hidden = true;
      if (!state.service) {
        $('svcNotFound').hidden = false;
        return;
      }

      const s = state.service;
      document.title = `${s.name} — SarathiDesk`;
      const iconBox = $('svcHeroIcon');
      iconBox.className = `feat-icon cat-color-${s.categoryId}`;
      clear(iconBox);
      iconBox.appendChild(svgIcon(CATEGORY_ICONS[s.categoryId] || CATEGORY_ICONS.certificate, 24));
      $('svcHeroCat').textContent = state.category.name;
      const tMeta = TYPE_BADGES[s.responseType] || TYPE_BADGES.json;
      const isSwitchedManual = s.fulfillmentMode === 'manual' && s.customFlow !== 'manual_callback' && s.customFlow !== 'll_exam';
      $('svcHeroType').className = isSwitchedManual ? 'badge badge-warn' : `badge ${tMeta.cls}`;
      $('svcHeroType').textContent = isSwitchedManual ? 'MANUAL DESK' : tMeta.label;
      if (!s.isEnabled) {
        $('svcHeroStatus').hidden = false;
        $('svcHeroStatus').className = 'badge badge-danger';
        $('svcHeroStatus').textContent = s.upstreamAvailable === false ? 'Offline Upstream' : 'Paused';
      }
      $('svcHeroTitle').textContent = s.name;
      $('svcHeroDesc').textContent = s.shortDesc;
      $('svcHeroPrice').textContent = s.isCustomUserPrice
        ? `${formatPrice(s.retailPriceInr, s.customFlow === 'manual_callback')} · Custom`
        : formatPrice(s.retailPriceInr, s.customFlow === 'manual_callback');

      $('svcContent').hidden = false;
      if (window.SDMotion) window.SDMotion.refreshReveals();
      renderForm();
      renderRelated();
      if (state.user) {
        const refreshWalletBalance = async () => {
          try {
            const me = await request('/api/auth/me');
            const nextBal = Number(me?.data?.user?.wallet_balance_inr);
            if (Number.isFinite(nextBal)) {
              state.walletBalance = nextBal;
              const pill = $('svcHeaderWalletBalance');
              if (pill) pill.textContent = formatInr(nextBal);
            }
          } catch {
            // Keep last displayed balance on transient hiccup.
          }
        };

        const refreshAllLive = async () => {
          if (state.liveInFlight) return;
          state.liveInFlight = true;
          try {
            await Promise.all([loadServiceStatus(), loadServiceHistory(), loadServiceAudit(), refreshWalletBalance()]);
          } finally {
            state.liveInFlight = false;
          }
        };

        document.querySelectorAll('[data-svc-status-filter]').forEach((btn) => {
          btn.addEventListener('click', () => {
            setServiceStatusFilter(btn.getAttribute('data-svc-status-filter'), { scrollToHistory: true });
          });
        });
        document.querySelectorAll('[data-svc-filter-pill]').forEach((pill) => {
          pill.addEventListener('click', () => {
            const val = pill.getAttribute('data-svc-filter-pill') || 'ALL';
            state.statusFilter = val;
            syncServiceFilterUI();
            loadServiceHistory();
          });
        });

        const refBtn = $('svcRefreshStatusBtn');
        if (refBtn) {
          refBtn.addEventListener('click', async () => {
            refBtn.disabled = true;
            await refreshAllLive();
            refBtn.disabled = false;
          });
        }

        await refreshAllLive();

        state.liveTimer = window.setInterval(() => {
          if (!document.hidden && state.user) refreshAllLive();
        }, 15000);
        const onVis = () => {
          if (!document.hidden && state.user) refreshAllLive();
        };
        document.addEventListener('visibilitychange', onVis);
        window.addEventListener('pagehide', () => {
          if (state.liveTimer) {
            clearInterval(state.liveTimer);
            state.liveTimer = null;
          }
          document.removeEventListener('visibilitychange', onVis);
        });
      }
    } catch {
      $('svcLoading').hidden = true;
      $('svcNotFound').hidden = false;
    }
  });
})();
