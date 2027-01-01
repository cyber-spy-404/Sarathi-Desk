/* Safe DOM primitives, accessible modal focus-trapping, and formatting helpers */
(function () {
  /**
   * Builds DOM nodes safely using textContent (never innerHTML with untrusted data).
   */
  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    if (attrs && typeof attrs === 'object') {
      for (const [key, val] of Object.entries(attrs)) {
        if (val === undefined || val === null || val === false) continue;
        if (key === 'class') {
          node.className = String(val);
        } else if (key === 'text') {
          node.textContent = String(val);
        } else if (key === 'dataset' && typeof val === 'object') {
          for (const [dk, dv] of Object.entries(val)) {
            if (dv !== undefined && dv !== null) node.dataset[dk] = String(dv);
          }
        } else if (key.startsWith('on') && typeof val === 'function') {
          node.addEventListener(key.slice(2).toLowerCase(), val);
        } else if (val === true) {
          node.setAttribute(key, '');
        } else {
          node.setAttribute(key, String(val));
        }
      }
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      if (child instanceof Node) {
        node.appendChild(child);
      } else {
        node.appendChild(document.createTextNode(String(child)));
      }
    }
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function formatInr(amount) {
    const n = Number(amount || 0);
    return `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  function formatIst(isoStr) {
    if (!isoStr) return '—';
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return String(isoStr);
    try {
      return d.toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      });
    } catch {
      return d.toISOString().slice(0, 16).replace('T', ' ');
    }
  }

  const STATUS_META = {
    AWAITING_PAYMENT: { label: 'Awaiting Payment', cls: 'badge-warn' },
    PAYMENT_SUBMITTED: { label: 'Payment Under Review', cls: 'badge-info' },
    PAYMENT_REJECTED: { label: 'Payment Rejected', cls: 'badge-danger' },
    SUBMITTING: { label: 'Submitting…', cls: 'badge-info' },
    SUBMISSION_FAILED: { label: 'Submit Failed (Retry)', cls: 'badge-danger' },
    PENDING: { label: 'Pending', cls: 'badge-warn' },
    PROCESSING: { label: 'Processing', cls: 'badge-info' },
    COMPLETED: { label: 'Completed', cls: 'badge-success' },
    SUCCESS: { label: 'Completed', cls: 'badge-success' },
    FAILED: { label: 'Failed', cls: 'badge-danger' },
    REJECTED: { label: 'Rejected', cls: 'badge-danger' },
    CANCELLED: { label: 'Cancelled', cls: 'badge-danger' },
    SENT: { label: 'SMS Sent', cls: 'badge-success' },
    UNPAID: { label: 'Unpaid', cls: 'badge-warn' },
    SUBMITTED: { label: 'UTR Submitted', cls: 'badge-info' },
    VERIFIED: { label: 'Paid & Verified', cls: 'badge-success' },
    REFUNDED: { label: 'Refunded', cls: 'badge-info' },
  };

  function statusBadge(status) {
    const meta = STATUS_META[status] || { label: String(status || 'Unknown'), cls: '' };
    return el(
      'span',
      { class: `badge ${meta.cls}` },
      el('span', { class: 'badge-dot', 'aria-hidden': 'true' }),
      meta.label
    );
  }

  function svgIcon(pathD, size = 18) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const paths = Array.isArray(pathD) ? pathD : [pathD];
    for (const d of paths) {
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
    return svg;
  }

  function renderEmptyState({ iconPaths, title, description, ctaLabel, onCta, ctaVariant = 'primary', tone = '' }) {
    const ALLOWED_TONES = new Set(['pending', 'processing', 'approved', 'rejected', 'neutral']);
    const toneClass = ALLOWED_TONES.has(tone) ? ` is-${tone}` : '';
    const btnClass = ctaVariant === 'secondary' ? 'btn btn-secondary btn-sm' : 'btn btn-primary';
    return el(
      'div',
      { class: 'empty-state', role: 'status', 'aria-live': 'polite' },
      el('div', { class: `empty-icon${toneClass}` }, svgIcon(iconPaths, 22)),
      el('h3', { class: 'empty-title', text: title }),
      description ? el('p', { class: 'empty-desc', text: description }) : null,
      ctaLabel
        ? el('button', { type: 'button', class: btnClass, text: ctaLabel, onClick: onCta })
        : null
    );
  }

  function renderSkeletonRows(cols = 6, rows = 3) {
    const tbody = el('tbody');
    for (let r = 0; r < rows; r++) {
      const tr = el('tr');
      for (let c = 0; c < cols; c++) {
        tr.appendChild(el('td', {}, el('div', { class: 'skeleton', style: 'height:14px;width:82%;' })));
      }
      tbody.appendChild(tr);
    }
    return tbody;
  }

  // Accessible Modal Manager (focus trap, Escape close, backdrop close, restore trigger focus)
  let activeModal = null;
  let lastTrigger = null;

  function getFocusable(root) {
    return Array.from(
      root.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter((n) => n.offsetParent !== null);
  }

  function trapFocusKeydown(e) {
    if (!activeModal) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeModal();
      return;
    }
    if (e.key !== 'Tab') return;
    const focusables = getFocusable(activeModal);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  function openModal({ title, subtitle = null, bodyNodes = [], footerNodes = [], wide = false, onClose = null }) {
    closeModal(true);
    lastTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const closeBtn = el(
      'button',
      {
        type: 'button',
        class: 'icon-btn',
        'aria-label': 'Close dialog',
        onClick: () => closeModal(),
      },
      svgIcon('M18 6L6 18M6 6l12 12', 18)
    );

    const dialog = el(
      'div',
      { class: `modal-dialog${wide ? ' modal-dialog-wide' : ''}`, role: 'document' },
      el(
        'div',
        { class: 'modal-head' },
        el(
          'div',
          {},
          el('h2', { class: 'modal-title', id: 'sdModalTitle', text: title }),
          subtitle ? el('p', { class: 'card-desc', text: subtitle }) : null
        ),
        closeBtn
      ),
      el('div', { class: 'modal-body' }, ...bodyNodes),
      footerNodes.length ? el('div', { class: 'modal-foot' }, ...footerNodes) : null
    );

    const backdrop = el(
      'div',
      {
        class: 'modal-backdrop is-open',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': 'sdModalTitle',
        onClick: (e) => {
          if (e.target === backdrop) closeModal();
        },
      },
      dialog
    );

    backdrop._onClose = onClose;
    document.body.appendChild(backdrop);
    activeModal = backdrop;
    document.addEventListener('keydown', trapFocusKeydown);

    const focusables = getFocusable(dialog);
    if (focusables.length) focusables[0].focus();
    return backdrop;
  }

  function closeModal(skipRestore = false) {
    if (!activeModal) return;
    const node = activeModal;
    activeModal = null;
    document.removeEventListener('keydown', trapFocusKeydown);
    if (typeof node._onClose === 'function') {
      try {
        node._onClose();
      } catch {
        // Ignore cleanup callback errors.
      }
    }
    const reduced = window.SDMotion && window.SDMotion.prefersReduced();
    if (skipRestore || reduced) {
      node.remove();
    } else {
      node.classList.remove('is-open');
      node.classList.add('is-closing');
      window.setTimeout(() => node.remove(), 150);
    }
    if (!skipRestore && lastTrigger && document.contains(lastTrigger)) {
      lastTrigger.focus();
    }
    lastTrigger = null;
  }

  const INPUT_KEY_LABELS = Object.freeze({
    epic: 'EPIC',
    epic_no: 'EPIC',
    voter_card_number: 'EPIC',
    state: 'State',
    states: 'States',
    state_code: 'State',
    challan_state: 'Challan State',
    vehicle_number: 'Vehicle',
    vehicle: 'Vehicle',
    rc_number: 'RC',
    dl_number: 'DL',
    application_id: 'App ID',
    mobile_number: 'Mobile',
    mobile: 'Mobile',
    phonenumber: 'Phone',
    pan: 'PAN',
    pan_no: 'PAN',
    pan_number: 'PAN',
    aadhaar_number: 'Aadhaar',
    aadhaar_no: 'Aadhaar',
    aadhar_no: 'Aadhaar',
    uid: 'UID',
    uidno: 'UID',
    dob: 'DOB',
    ifsc: 'IFSC',
    gstin: 'GSTIN',
    upi_id: 'UPI',
    ca_number: 'CA No.',
    order_id: 'Order ID',
    fuel_type: 'Fuel',
    vehicle_type: 'Vehicle Type',
    insurance_type: 'Plan',
    owner_name: 'Owner',
    card_type: 'Card',
    cardtype: 'Card',
    chiptype: 'Chip',
    type: 'Type',
    ration_type: 'Ration',
    ration_number: 'Ration No.',
    uan: 'UAN',
    language: 'Lang',
    step: 'Step',
    name: 'Name',
    father_name: 'Father',
    gender: 'Gender',
  });

  function formatInputKey(rawKey) {
    const k = String(rawKey || '').trim();
    const lower = k.toLowerCase();
    if (INPUT_KEY_LABELS[lower]) return INPUT_KEY_LABELS[lower];
    return k
      .replace(/_/g, ' ')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/\b\w/g, (m) => m.toUpperCase());
  }

  /**
   * Parses machine-formatted request_summary strings like "epic=6556HUIBJ • state=Uttarakhand"
   * into structured, scannable key–value chips using safe textContent nodes (zero innerHTML).
   */
  function renderInputChips(summary, extraPairs = []) {
    const parts = [];
    const raw = String(summary || '').trim();
    if (raw && raw !== '—') {
      for (const seg of raw.split(/\s*[•·]\s*/)) {
        const clean = seg.trim();
        if (!clean) continue;
        const eqIdx = clean.indexOf('=');
        if (eqIdx > 0) {
          const key = clean.slice(0, eqIdx).trim();
          const val = clean.slice(eqIdx + 1).trim();
          if (val) parts.push([formatInputKey(key), val]);
        } else {
          parts.push([null, clean]);
        }
      }
    }
    if (Array.isArray(extraPairs)) {
      for (const pair of extraPairs) {
        if (pair && pair[1]) parts.push([pair[0] || null, String(pair[1]).trim()]);
      }
    }
    if (!parts.length) {
      return el('span', { class: 'cell-sub', text: '—' });
    }
    return el(
      'div',
      { class: 'input-chips' },
      ...parts.map(([label, val]) =>
        el(
          'span',
          { class: 'input-chip' },
          label ? el('span', { class: 'input-chip-key', text: label }) : null,
          label ? el('span', { class: 'input-chip-sep', 'aria-hidden': 'true' }) : null,
          el('span', { class: 'input-chip-val tabular', text: val })
        )
      )
    );
  }

  /**
   * @typedef {'success'|'warning'|'danger'|'info'|'muted'} RemarkTone
   * @typedef {{
   *   tone: RemarkTone,
   *   tag: string,
   *   isPlaceholder: boolean,
   *   iconPaths: ReadonlyArray<string>
   * }} RemarkMeta
   * @typedef {{
   *   label?: string,
   *   status?: string|null
   * }} RemarkBoxOptions
   */

  const REMARK_ICONS = Object.freeze({
    success: Object.freeze(['M22 11.08V12a10 10 0 1 1-5.93-9.14', 'M22 4L12 14.01l-3-3']),
    warning: Object.freeze(['M12 9v4', 'M12 17h.01', 'M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z']),
    danger: Object.freeze(['M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z', 'M15 9l-6 6', 'M9 9l6 6']),
    info: Object.freeze(['M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z', 'M12 16v-4', 'M12 8h.01']),
    muted: Object.freeze(['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z', 'M14 2v6h6', 'M9 14h6']),
  });

  // Pre-compiled flat non-backtracking patterns (V8 native Irregexp fast path; zero nested quantifiers = ReDoS-safe).
  const RE_PLACEHOLDER_REMARK = /^(?:not applicable|n\/a|na|none|nil|-+|—|null|undefined|no remarks?)[.!?\s]*$/i;
  const RE_REMARK_DANGER = /reject|fail|invalid|mismatch|incorrect|expired|blocked|error|denied|not found|already exists/i;
  const RE_REMARK_REFUND = /refund|credited back/i;
  const RE_REMARK_SUCCESS = /completed|passed|approved|cleared|successful|ready to download|payment received/i;
  const RE_REMARK_WARNING = /pending|processing|queue|waiting|awaiting upload|will upload|uploading|quote|verify otp|manually|shortly/i;

  const REMARK_STATUS_META = Object.freeze({
    COMPLETED: Object.freeze({ tone: 'success', tag: 'Completed' }),
    SUCCESS: Object.freeze({ tone: 'success', tag: 'Completed' }),
    VERIFIED: Object.freeze({ tone: 'success', tag: 'Verified' }),
    REJECTED: Object.freeze({ tone: 'danger', tag: 'Rejected' }),
    FAILED: Object.freeze({ tone: 'danger', tag: 'Failed' }),
    SUBMISSION_FAILED: Object.freeze({ tone: 'danger', tag: 'Action Needed' }),
    REFUNDED: Object.freeze({ tone: 'info', tag: 'Refunded' }),
    PENDING: Object.freeze({ tone: 'warning', tag: 'Pending' }),
    PROCESSING: Object.freeze({ tone: 'warning', tag: 'Processing' }),
    PAYMENT_SUBMITTED: Object.freeze({ tone: 'warning', tag: 'In Review' }),
  });

  /**
   * Classifies a remark/message string into a semantic highlight tone.
   * Uses pre-compiled flat regexes (O(L) bounded to 500 chars, V8 Irregexp fast path, zero backtracking).
   * @param {string|null|undefined} rawText
   * @param {string|null|undefined} [orderStatus]
   * @returns {RemarkMeta}
   */
  function classifyRemark(rawText, orderStatus = null) {
    const trimmed = String(rawText ?? '').trim();
    if (!trimmed || RE_PLACEHOLDER_REMARK.test(trimmed)) {
      return {
        tone: 'muted',
        tag: 'Not Provided',
        isPlaceholder: true,
        iconPaths: REMARK_ICONS.muted,
      };
    }

    const bounded = trimmed.length > 500 ? trimmed.slice(0, 500) : trimmed;
    if (RE_REMARK_DANGER.test(bounded)) {
      return { tone: 'danger', tag: 'Alert', isPlaceholder: false, iconPaths: REMARK_ICONS.danger };
    }
    if (RE_REMARK_REFUND.test(bounded)) {
      return { tone: 'info', tag: 'Refund', isPlaceholder: false, iconPaths: REMARK_ICONS.info };
    }
    if (RE_REMARK_SUCCESS.test(bounded)) {
      return { tone: 'success', tag: 'Completed', isPlaceholder: false, iconPaths: REMARK_ICONS.success };
    }
    if (RE_REMARK_WARNING.test(bounded)) {
      return { tone: 'warning', tag: 'Update', isPlaceholder: false, iconPaths: REMARK_ICONS.warning };
    }

    const statusKey = String(orderStatus ?? '').trim().toUpperCase();
    const mapped = Object.prototype.hasOwnProperty.call(REMARK_STATUS_META, statusKey)
      ? REMARK_STATUS_META[statusKey]
      : null;
    if (mapped) {
      return {
        tone: mapped.tone,
        tag: mapped.tag,
        isPlaceholder: false,
        iconPaths: REMARK_ICONS[mapped.tone],
      };
    }
    return { tone: 'info', tag: 'Note', isPlaceholder: false, iconPaths: REMARK_ICONS.info };
  }

  /**
   * Renders a semantically highlighted Remark/Message card using safe textContent nodes.
   * @param {string|null|undefined} rawText
   * @param {RemarkBoxOptions} [opts]
   * @returns {HTMLElement}
   */
  function renderRemarkBox(rawText, opts = {}) {
    const label = String(opts?.label ?? 'Remark').trim() || 'Remark';
    const text = String(rawText ?? '').trim();
    const meta = classifyRemark(text, opts?.status ?? null);

    return el(
      'div',
      { class: `remark-box is-${meta.tone}`, role: 'note' },
      el(
        'div',
        { class: 'remark-box-head' },
        el(
          'span',
          { class: 'remark-box-title' },
          el('span', { class: 'remark-box-icon', 'aria-hidden': 'true' }, svgIcon(meta.iconPaths, 14)),
          el('span', { text: label })
        ),
        el('span', { class: `remark-box-tag is-${meta.tone}`, text: meta.tag })
      ),
      el('div', {
        class: `remark-box-body${meta.isPlaceholder ? ' is-placeholder' : ''}`,
        text: text || '—',
      })
    );
  }

  function setFieldError(inputId, msg) {
    const errEl = document.getElementById(`${inputId}Error`);
    if (errEl) {
      errEl.textContent = msg || '';
      errEl.hidden = !msg;
    }
  }

  /**
   * Stamps thead column titles onto each tbody cell as data-label so <=767px viewports
   * render clean stacked key-value cards instead of clipped horizontal-scroll tables.
   */
  function enableMobileCards(wrap) {
    if (!wrap || typeof wrap.querySelector !== 'function') return wrap;
    const table = wrap.querySelector('table');
    if (!table) return wrap;
    const headers = Array.from(table.querySelectorAll('thead th')).map((th) => th.textContent.trim());
    if (!headers.length) return wrap;
    wrap.classList.add('table-mobile-cards');
    const rows = table.querySelectorAll('tbody tr');
    rows.forEach((tr) => {
      Array.from(tr.children).forEach((td, i) => {
        if (headers[i]) td.setAttribute('data-label', headers[i]);
      });
    });
    return wrap;
  }

  const DEFAULT_PREVIEW_LIMIT = 5;

  /**
   * Slices a list to a fast preview window unless expanded.
   * Complexity: O(limit) when collapsed, O(n) when expanded. Zero innerHTML.
   */
  function sliceForPreview(items, { expanded = false, limit = DEFAULT_PREVIEW_LIMIT } = {}) {
    const arr = Array.isArray(items) ? items : [];
    const safeLimit = Math.max(1, Number(limit) || DEFAULT_PREVIEW_LIMIT);
    const hasMore = arr.length > safeLimit;
    const visible = !hasMore || expanded ? arr : arr.slice(0, safeLimit);
    return { visible, hasMore, total: arr.length, limit: safeLimit };
  }

  function renderViewAllFooter({ total, visibleCount, expanded, onToggle, scrollTarget = null, label = 'items' }) {
    if (!total || (visibleCount >= total && !expanded)) return null;
    const countText = expanded
      ? `Showing all ${total} ${label}`
      : `Showing ${visibleCount} of ${total} ${label}`;
    const btnText = expanded ? 'Show Less' : `View All (${total})`;
    const chevron = svgIcon(['M6 9l6 6 6-6'], 15);
    chevron.classList.add('list-preview-chevron');
    if (expanded) chevron.classList.add('is-expanded');
    const btn = el(
      'button',
      {
        type: 'button',
        class: 'btn btn-secondary btn-sm list-preview-btn',
        'aria-expanded': expanded ? 'true' : 'false',
        onClick: () => {
          onToggle(!expanded);
          if (expanded && scrollTarget && typeof scrollTarget.scrollIntoView === 'function') {
            scrollTarget.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }
        },
      },
      el('span', { text: btnText }),
      chevron
    );
    return el(
      'div',
      { class: 'list-preview-footer' },
      el('span', { class: 'list-preview-count', text: countText }),
      btn
    );
  }

  function renderLiveProgress({ label = 'Processing live…', compact = false } = {}) {
    return el(
      'div',
      {
        class: compact ? 'live-progress is-compact' : 'live-progress',
        role: 'status',
        'aria-live': 'polite',
      },
      el(
        'div',
        { class: 'live-progress-head' },
        el('span', { class: 'live-dot', 'aria-hidden': 'true' }),
        el('span', { text: label })
      ),
      el(
        'div',
        {
          class: 'live-progress-track',
          role: 'progressbar',
          'aria-label': label,
          'aria-valuetext': 'Processing automatically',
        },
        el('span', { class: 'live-progress-bar', 'aria-hidden': 'true' })
      )
    );
  }

  const RESPONSE_KEY_LABELS = Object.freeze({
    fulfillment_mode: 'Fulfillment Mode',
    contact_eta: 'Estimated Contact',
    requires_otp: 'OTP Verification',
    option: 'Selected Option',
    pan_masked: 'PAN',
    aadhaar_masked: 'Aadhaar',
    has_rc: 'RC Document',
    has_photo: 'Vehicle Photo',
    terms_accepted: 'Terms',
    submitted_at: 'Submitted (IST)',
    application_no: 'Application No.',
    reference_id: 'Reference ID',
    paid: 'Payment',
    challan_stage: 'Stage',
    challan_amount_inr: 'Challan Amount',
    service_charge_inr: 'Service Charge',
    total_amount_inr: 'Total Amount',
  });
  const ADMIN_VISIBLE_META_KEYS = new Set(['fulfillment_mode']);
  const HIDDEN_RESPONSE_KEYS = new Set([
    'fulfillment_mode',
    'request_type',
    'preview_file_path',
    'file_path',
    'local_path',
    'disk_path',
    'screenshot_path',
    'wholesale_cost_inr',
    'wholesale',
    'upstream_price_inr',
    'upstream_available',
    'upstream_status',
    'upstream',
    'provider',
    'vendor',
    'source_api',
    'primeapi_order_id',
    'primeapi_ref_id',
    'primeapi_served_by',
    'primeapi_last_error',
    'internal_note',
    'debug',
    'raw',
    'raw_response',
    'stack',
    'trace',
    'error_stack',
    'token',
    'secret',
    'password',
    'll_password',
    'api_key',
    'apikey',
    'csrf_token',
    'old_balance',
    'new_balance',
    'fee',
    'digital_print_application_no',
    'digital_print_reference_id',
    'pdf_url',
    'udyam_certificate_url',
    'download_url',
    'preview_url',
  ]);
  const HIDDEN_RESPONSE_KEY_RE = /^(?:upstream|primeapi|internal)_|_path$/i;
  const MASK_MOBILE_KEYS = new Set(['mobile_number', 'mobile', 'phone', 'phonenumber', 'alt_mobile', 'contact_number']);
  const MASK_AADHAAR_KEYS = new Set(['aadhaar_number', 'aadhaar_no', 'aadhar_no', 'uid', 'uidno']);
  const MASK_PAN_KEYS = new Set(['pan_number', 'pan_no', 'pan']);
  const MASK_EMAIL_KEYS = new Set(['email', 'user_email', 'contact_email']);
  const ISO_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

  function maskClientValue(lowerKey, rawVal) {
    const str = String(rawVal || '').trim();
    if (!str) return { value: '', masked: false };
    if (MASK_MOBILE_KEYS.has(lowerKey)) {
      if (/[•*X]/i.test(str)) return { value: str, masked: true };
      const digits = str.replace(/\D/g, '');
      return { value: digits.length < 6 ? '••••••' : `${'•'.repeat(Math.max(4, digits.length - 4))}${digits.slice(-4)}`, masked: true };
    }
    if (MASK_AADHAAR_KEYS.has(lowerKey)) {
      if (/[•*X]/i.test(str)) return { value: str, masked: true };
      const digits = str.replace(/\D/g, '');
      return { value: digits.length === 12 ? `••••••••${digits.slice(-4)}` : '••••••••••••', masked: true };
    }
    if (MASK_PAN_KEYS.has(lowerKey)) {
      if (/[•*]/i.test(str)) return { value: str, masked: true };
      const up = str.toUpperCase();
      return { value: up.length === 10 ? `${up.slice(0, 2)}•••••${up.slice(-3)}` : '••••••••••', masked: true };
    }
    if (MASK_EMAIL_KEYS.has(lowerKey)) {
      if (str.includes('•') || !str.includes('@')) return { value: str, masked: str.includes('•') };
      const at = str.indexOf('@');
      const local = str.slice(0, at);
      return { value: `${local.slice(0, local.length > 2 ? 2 : 1)}••••${str.slice(at)}`, masked: true };
    }
    return { value: str, masked: str.includes('•') && (lowerKey.endsWith('_masked')) };
  }

  function formatResponseLabel(rawKey) {
    const lower = String(rawKey || '').trim().toLowerCase();
    return RESPONSE_KEY_LABELS[lower] || formatInputKey(rawKey);
  }

  /**
   * Renders customer-safe structured Request Details instead of raw JSON dumps.
   * Strips internal operational keys, omits nulls/duplicates, formats timestamps in IST,
   * and masks sensitive PII fields (zero innerHTML).
   */
  function renderServiceResponseDetails(responseData, opts = {}) {
    if (!responseData || typeof responseData !== 'object') return null;
    const includeAdmin = Boolean(opts.includeAdmin);
    const hideMessage = Boolean(opts.hideMessage);
    const dedupeMessage = String(opts.dedupeMessage || '').trim();
    const label = opts.label || 'Request Details';
    const rows = [];
    let hasMasked = false;

    const visit = (obj, prefix = '', depth = 0) => {
      if (!obj || typeof obj !== 'object' || depth > 3) return;
      for (const [k, v] of Object.entries(obj)) {
        const lower = String(k).toLowerCase();
        const isAdminAllowed = includeAdmin && ADMIN_VISIBLE_META_KEYS.has(lower);
        if (!isAdminAllowed && (HIDDEN_RESPONSE_KEYS.has(lower) || HIDDEN_RESPONSE_KEY_RE.test(lower))) continue;
        if (hideMessage && lower === 'message' && depth === 0) continue;
        if (v === null || v === undefined || v === '') continue;
        if (dedupeMessage && lower === 'message' && depth === 0 && String(v).trim() === dedupeMessage) continue;
        const fieldLabel = prefix ? `${prefix} · ${formatResponseLabel(k)}` : formatResponseLabel(k);
        if (typeof v === 'boolean') {
          if (!v && (lower === 'has_photo' || lower === 'has_rc' || lower === 'terms_accepted')) continue;
          let boolText = v ? 'Yes' : 'No';
          if (lower === 'requires_otp') boolText = v ? 'Required' : 'Not required';
          else if (lower === 'has_rc' || lower === 'has_photo') boolText = 'Uploaded';
          else if (lower === 'terms_accepted') boolText = 'Accepted';
          else if (lower === 'paid') boolText = v ? 'Paid' : 'Pending';
          rows.push({ key: fieldLabel, value: boolText, mono: false });
          continue;
        }
        if (Array.isArray(v)) {
          const cleanItems = v.filter((it) => it !== null && it !== undefined && it !== '' && typeof it !== 'object');
          if (cleanItems.length) {
            rows.push({ key: fieldLabel, value: cleanItems.map(String).join(', '), mono: false });
          }
          continue;
        }
        if (typeof v === 'object') {
          visit(v, fieldLabel, depth + 1);
          continue;
        }
        if (typeof v === 'number') {
          rows.push({ key: fieldLabel, value: lower.endsWith('_inr') ? formatInr(v) : String(v), mono: true });
          continue;
        }
        const rawStr = String(v).trim();
        if (!rawStr) continue;
        if (lower === 'fulfillment_mode') {
          rows.push({ key: fieldLabel, value: rawStr.toLowerCase() === 'manual' ? 'Manual' : rawStr.toUpperCase(), mono: false });
          continue;
        }
        if (ISO_TS_RE.test(rawStr)) {
          rows.push({ key: fieldLabel, value: formatIst(rawStr), mono: true });
          continue;
        }
        if (includeAdmin) {
          const isMono = lower.includes('mobile') || lower.includes('phone') || lower.includes('aadhaar') || lower.includes('pan') || lower.includes('vehicle_number') || lower.includes('rc_number') || lower.includes('dl_number') || lower.includes('code') || lower.includes('id') || lower === 'ifsc' || lower === 'gstin';
          rows.push({ key: fieldLabel, value: rawStr, mono: isMono });
          continue;
        }
        const masked = maskClientValue(lower, rawStr);
        if (masked.masked) hasMasked = true;
        const isMono = masked.masked || lower.includes('vehicle_number') || lower.includes('rc_number') || lower.includes('dl_number') || lower.includes('code') || lower.includes('id') || lower === 'ifsc' || lower === 'gstin';
        rows.push({ key: fieldLabel, value: masked.value, mono: isMono });
      }
    };
    visit(responseData);

    if (!rows.length) return null;

    const kv = el('div', { class: 'svc-result-kv' });
    for (const r of rows) {
      kv.appendChild(el('span', { class: 'kv-key', text: r.key }));
      kv.appendChild(el('span', { class: r.mono ? 'kv-val mono tabular' : 'kv-val tabular', text: r.value }));
    }

    return el(
      'div',
      { class: 'stack', style: 'gap:6px;' },
      el(
        'div',
        { class: 'svc-response-head' },
        el('span', { class: 'field-label', text: label }),
        !includeAdmin && hasMasked
          ? el(
              'span',
              { class: 'svc-privacy-pill', title: 'Sensitive details are masked for your privacy.' },
              svgIcon(['M12 3l7 3v6c0 4.5-3 7.8-7 9-4-1.2-7-4.5-7-9V6l7-3z', 'M9.5 12l1.8 1.8 3.5-3.8'], 12),
              el('span', { text: 'Privacy Protected' })
            )
          : null
      ),
      kv
    );
  }

  window.SDUi = {
    el,
    clear,
    formatInr,
    formatIst,
    statusBadge,
    renderLiveProgress,
    renderInputChips,
    renderServiceResponseDetails,
    classifyRemark,
    renderRemarkBox,
    svgIcon,
    renderEmptyState,
    renderSkeletonRows,
    openModal,
    closeModal,
    setFieldError,
    enableMobileCards,
    sliceForPreview,
    renderViewAllFooter,
  };
})();
