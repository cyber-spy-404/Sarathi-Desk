/* SarathiDesk Service Catalog Hub — 19 Main Categories Accordion, 83 Sub-Services,
 * Featured Services Grid & Dynamic Parameter Modal (CSP-safe, zero innerHTML).
 */
(function () {
  const { request, toast } = window.SDApi;
  const { el, clear, formatInr, formatIst, statusBadge, renderInputChips, renderRemarkBox, renderEmptyState, svgIcon, openModal, closeModal, enableMobileCards, sliceForPreview, renderViewAllFooter } = window.SDUi;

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

  const catalogState = {
    catalog: null,
    openCategoryIds: new Set(),
    searchQuery: '',
    serviceOrders: [],
    serviceStatusFilter: 'ALL',
    serviceOrdersExpanded: false,
    hooks: {
      isAuthenticated: () => false,
      getWalletBalance: () => 0,
      onBalanceUpdate: () => {},
      onOpenLlExamForm: () => {},
      onOpenWallet: () => {},
      onRequireLogin: () => {},
    },
  };

  function $(id) {
    return document.getElementById(id);
  }

  function catIcon(catId, size = 20) {
    const paths = CATEGORY_ICONS[catId] || CATEGORY_ICONS.certificate;
    return svgIcon(paths, size);
  }

  function formatPrice(amount) {
    const n = Number(amount || 0);
    return n <= 0 ? 'Free' : formatInr(n);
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

  function renderSubServiceCard(service) {
    const tMeta = TYPE_BADGES[service.responseType] || TYPE_BADGES.json;
    const priceCls = Number(service.retailPriceInr) <= 0 ? 'subsvc-price is-free' : 'subsvc-price';
    const isDisabled = !service.isEnabled;

    return el(
      'div',
      { class: 'subsvc-card' },
      el(
        'div',
        { class: 'stack', style: 'gap:6px;' },
        el(
          'div',
          { class: 'subsvc-head' },
          el('div', { class: 'subsvc-title', text: service.name }),
          el('span', { class: `badge ${tMeta.cls}`, text: tMeta.label })
        ),
        el('div', { class: 'subsvc-desc', text: service.shortDesc }),
        service.notes ? el('div', { class: 'field-hint', text: service.notes }) : null
      ),
      el(
        'div',
        { class: 'subsvc-foot' },
        el('span', { class: priceCls, text: formatPrice(service.retailPriceInr) }),
        el('a', {
          class: isDisabled ? 'btn btn-secondary btn-sm' : 'btn btn-primary btn-sm',
          href: `/services/${encodeURIComponent(service.slug)}`,
          text: isDisabled
            ? service.upstreamAvailable === false
              ? 'Offline'
              : 'Unavailable'
            : service.customFlow === 'll_exam'
              ? 'Open Page'
              : service.customFlow === 'manual_callback'
                ? 'Request Now'
                : 'Open Page',
        })
      )
    );
  }

  function populateCategoryPanel(collapse, cat, services, { animate = false } = {}) {
    if (!collapse) return;
    let panel = collapse.querySelector('.cat-panel');
    if (!panel) {
      const subGrid = el('div', { class: 'subsvc-grid' }, ...services.map(renderSubServiceCard));
      if (animate && window.SDMotion) {
        window.SDMotion.staggerChildren(subGrid);
      }
      panel = el('div', { class: 'cat-panel' }, subGrid);
      const inner = collapse.querySelector('.cat-collapse-inner');
      if (inner) inner.appendChild(panel);
    } else if (animate && window.SDMotion) {
      const subGrid = panel.querySelector('.subsvc-grid');
      if (subGrid) window.SDMotion.staggerChildren(subGrid);
    }
  }

  function setCategoryOpenState(card, trigger, collapse, cat, services, open, { immediate = false, animateSub = false } = {}) {
    if (open) {
      populateCategoryPanel(collapse, cat, services, { animate: animateSub });
      collapse.setAttribute('aria-hidden', 'false');
      collapse.removeAttribute('inert');
      trigger.setAttribute('aria-expanded', 'true');
      if (immediate) {
        card.classList.add('is-open');
      } else {
        // Double rAF guarantees browser commits 0fr state before transitioning to 1fr on first expand.
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => {
            if (trigger.getAttribute('aria-expanded') === 'true') {
              card.classList.add('is-open');
            }
          });
        });
      }
    } else {
      trigger.setAttribute('aria-expanded', 'false');
      collapse.setAttribute('aria-hidden', 'true');
      collapse.setAttribute('inert', '');
      card.classList.remove('is-open');
    }
  }

  function renderCategoriesAccordion(containerId = 'serviceCategoriesList', { animateList = false } = {}) {
    const container = $(containerId);
    if (!container || !catalogState.catalog) return;
    clear(container);

    const q = catalogState.searchQuery.trim().toLowerCase();
    const cats = catalogState.catalog.categories;
    let totalMatches = 0;

    for (const cat of cats) {
      const catMatches =
        !q ||
        cat.name.toLowerCase().includes(q) ||
        cat.shortDesc.toLowerCase().includes(q);
      const matchingServices = q
        ? cat.services.filter(
            (s) =>
              catMatches ||
              s.name.toLowerCase().includes(q) ||
              s.slug.toLowerCase().includes(q) ||
              s.shortDesc.toLowerCase().includes(q)
          )
        : cat.services;

      if (q && matchingServices.length === 0) continue;
      totalMatches += matchingServices.length;

      const isOpen = q ? true : catalogState.openCategoryIds.has(cat.id);
      const panelId = `catPanel-${containerId}-${cat.id}`;

      const card = el('div', { class: `cat-card${isOpen ? ' is-open' : ''}`, dataset: { catId: cat.id } });
      const collapseInner = el('div', { class: 'cat-collapse-inner' });
      const collapse = el(
        'div',
        {
          id: panelId,
          class: 'cat-collapse',
          role: 'region',
          'aria-label': cat.name,
          'aria-hidden': String(!isOpen),
          inert: !isOpen,
        },
        collapseInner
      );

      if (isOpen) {
        populateCategoryPanel(collapse, cat, matchingServices, { animate: false });
      }

      const trigger = el(
        'button',
        {
          type: 'button',
          class: 'cat-trigger',
          'aria-expanded': String(isOpen),
          'aria-controls': panelId,
          onClick: () => {
            const opening = trigger.getAttribute('aria-expanded') !== 'true';
            if (opening) catalogState.openCategoryIds.add(cat.id);
            else catalogState.openCategoryIds.delete(cat.id);
            // Toggle in place: preserves focus, scroll position, and smooth chevron + height reversal.
            setCategoryOpenState(card, trigger, collapse, cat, matchingServices, opening, {
              immediate: false,
              animateSub: opening && !q,
            });
          },
        },
        el('span', { class: `cat-icon-box cat-color-${cat.id}`, 'aria-hidden': 'true' }, catIcon(cat.id, 20)),
        el(
          'span',
          { class: 'cat-text' },
          el('span', { class: 'cat-name', text: cat.name }),
          el('span', { class: 'cat-sub', text: cat.shortDesc })
        ),
        el('span', { class: 'cat-count-pill', text: String(matchingServices.length) }),
        svgIcon('M6 9l6 6 6-6', 18)
      );
      trigger.lastChild.classList.add('cat-chevron');

      card.appendChild(trigger);
      card.appendChild(collapse);
      container.appendChild(card);
    }

    if (animateList && !q && window.SDMotion) {
      window.SDMotion.staggerChildren(container);
    }

    if (totalMatches === 0) {
      container.appendChild(
        el(
          'div',
          { class: 'card empty-state' },
          el('h3', { class: 'empty-title', text: 'No matching services found' }),
          el('p', { class: 'empty-desc', text: `No category or service matched "${catalogState.searchQuery}".` }),
          el('button', {
            type: 'button',
            class: 'btn btn-secondary btn-sm',
            text: 'Clear Search',
            onClick: () => {
              catalogState.searchQuery = '';
              const hs = $('heroSearchInput');
              if (hs) hs.value = '';
              const cs = $('catalogSearchInput');
              if (cs) cs.value = '';
              renderCategoriesAccordion(containerId);
            },
          })
        )
      );
    }
  }

  function renderFeaturedServices(containerId = 'featuredServicesGrid') {
    const container = $(containerId);
    if (!container || !catalogState.catalog) return;
    clear(container);

    const featured = catalogState.catalog.featured || [];
    for (const s of featured) {
      const priceLabel = formatPrice(s.retailPriceInr);
      container.appendChild(
        el(
          'a',
          {
            class: 'feat-card hot-card',
            href: `/services/${encodeURIComponent(s.slug)}`,
          },
          el(
            'div',
            { class: 'feat-top' },
            el('span', { class: `feat-icon cat-color-${s.categoryId}`, 'aria-hidden': 'true' }, catIcon(s.categoryId, 20)),
            el(
              'span',
              { class: 'hot-badges' },
              el('span', { class: 'badge hot-pill', text: 'HOT' }),
              el('span', { class: `badge ${s.retailPriceInr > 0 ? 'badge-info' : 'badge-success'} mono`, text: priceLabel })
            )
          ),
          el('div', { class: 'feat-title', text: s.name }),
          el('div', { class: 'feat-sub', text: s.shortDesc })
        )
      );
    }
    if (window.SDMotion) {
      window.SDMotion.staggerChildren(container);
    }
  }

  function openServiceResultModal(service, order) {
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
    const walletBal = Number(catalogState.hooks.getWalletBalance() || 0);
    const hasSufficientWallet = walletBal >= challanTotalAmt;

    const nodes = [
      el(
        'div',
        { class: 'row-between' },
        el('span', { class: 'field-label', text: 'Execution Status' }),
        statusBadge(order.status)
      ),
      el(
        'div',
        { class: 'svc-result-kv' },
        el('span', { class: 'kv-key', text: 'Order Code' }),
        el('span', { class: 'kv-val mono', text: order.order_code }),
        el('span', { class: 'kv-key', text: 'Ref ID' }),
        el('span', { class: 'kv-val mono', text: order.primeapi_ref_id || '—' }),
        el('span', { class: 'kv-key', text: 'Total Amount' }),
        el('span', {
          class: 'kv-val mono',
          text: isChallan && order.challan_stage === 'AWAITING_QUOTE'
            ? 'Pending Quote'
            : formatPrice(isChallan ? challanTotalAmt : order.price_charged_inr),
        }),
        isChallan && order.challan_state ? el('span', { class: 'kv-key', text: 'State' }) : null,
        isChallan && order.challan_state ? el('span', { class: 'kv-val', text: order.challan_state }) : null,
        el('span', { class: 'kv-key', text: 'Time (IST)' }),
        el('span', { class: 'kv-val mono', text: formatIst(order.created_at) })
      ),
    ];

    if (order.primeapi_message) {
      nodes.push(renderRemarkBox(order.primeapi_message, { label: 'Status Remark', status: order.status }));
    }

    if (order.has_file && !isChallanUnpaid && order.file_mime && order.file_mime.startsWith('image/')) {
      nodes.push(
        el('img', {
          class: 'proof-img',
          src: `/api/services/orders/${order.id}/file`,
          alt: `${service.name} result image`,
        })
      );
    }

    if (isChallan) {
      if (order.challan_stage === 'AWAITING_QUOTE') {
        nodes.push(
          el(
            'div',
            { class: 'stack', style: 'gap:6px;' },
            el('span', { class: 'field-label', text: 'Service Response' }),
            el('div', { class: 'message-box', text: "We'll inform you shortly regarding for this" })
          )
        );
      } else {
        const shortfall = Math.max(0, Math.round((challanTotalAmt - walletBal) * 100) / 100);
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
            el('div', { class: 'banner banner-info', text: 'Challan PDF is ready — pay from your wallet to unlock & download it.' })
          );
        }
        if (order.paid && !order.has_final_pdf && order.challan_stage === 'PAID') {
          quoteCard.appendChild(
            el('div', { class: 'banner banner-info', text: 'Payment received! Our team is uploading your final challan PDF shortly. You will also receive an email when it is ready to download.' })
          );
        }
        quoteCard.appendChild(
          el(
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
          )
        );
        const stateArr = Array.isArray(order.challan_states) && order.challan_states.length
          ? order.challan_states
          : order.challan_state
            ? String(order.challan_state).split(',').map((s) => s.trim()).filter(Boolean)
            : [];
        if (stateArr.length || isChallanReadyToPay) {
          quoteCard.appendChild(
            el(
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
                      text: formatInr(walletBal),
                    })
                  )
                : null
            )
          );
        }
        if (isChallanReadyToPay && !hasSufficientWallet) {
          quoteCard.appendChild(
            el('div', { class: 'banner banner-warn', text: `Insufficient wallet balance — add at least ${formatInr(shortfall)} (min top-up ₹500) to pay.` })
          );
        }
        nodes.push(
          el(
            'div',
            { class: 'stack', style: 'gap:6px;' },
            el('span', { class: 'field-label', text: 'Challan Summary & Payment' }),
            quoteCard
          )
        );
      }
    } else if (order.response_data) {
      nodes.push(
        el(
          'div',
          { class: 'stack', style: 'gap:6px;' },
          el('span', { class: 'field-label', text: 'Service Response' }),
          el('pre', { class: 'svc-json-pre', text: JSON.stringify(order.response_data, null, 2) })
        )
      );
    }

    const foot = [el('button', { type: 'button', class: 'btn btn-secondary', text: 'Close', onClick: () => closeModal() })];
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
                catalogState.hooks.onBalanceUpdate(payRes.data.wallet_balance_inr);
              }
              toast(`Challan payment of ${formatInr(challanTotalAmt)} successful!`, 'success', 5000);
              loadServiceOrders();
              openServiceResultModal(service, payRes.data.order);
            } catch (err) {
              toast(err.message || 'Payment failed.', 'danger', 5500);
              payBtn.disabled = false;
            }
          },
        });
        foot.unshift(payBtn);
      } else {
        foot.unshift(
          el('button', {
            type: 'button',
            class: 'btn btn-primary',
            text: 'Top Up Wallet',
            onClick: () => {
              closeModal();
              catalogState.hooks.onOpenWallet();
            },
          })
        );
      }
    } else if (order.has_file && !isChallanUnpaid) {
      foot.unshift(
        el('a', {
          class: 'btn btn-download-success',
          href: `/api/services/orders/${order.id}/file?download=1`,
          text: order.file_mime === 'application/pdf' ? 'Download PDF' : 'Download Image',
        })
      );
    }

    openModal({
      title: `${service.name}`,
      subtitle: `Result for ${order.order_code}`,
      wide: true,
      bodyNodes: nodes,
      footerNodes: foot,
    });
  }

  function openServiceModal(service) {
    if (!catalogState.hooks.isAuthenticated()) {
      toast('Please sign in or register first to use this service.', 'info');
      catalogState.hooks.onRequireLogin();
      return;
    }

    if (service.customFlow === 'll_exam') {
      catalogState.hooks.onOpenLlExamForm();
      return;
    }

    const price = Number(service.retailPriceInr || 0);
    const bal = Number(catalogState.hooks.getWalletBalance() || 0);
    const needsTopup = price > 0 && bal < price;

    const fieldRefs = new Map();
    const errRefs = new Map();
    const fileDataMap = new Map();
    const banner = el('div', { class: 'banner banner-danger', role: 'alert', hidden: true });

    const singleField = service.params.length === 1;
    const fieldsContainer = el('div', { class: singleField ? 'form-grid' : 'form-grid form-grid-2' });
    for (const p of service.params) {
      const id = `svcField-${p.name}`;
      let input;
      let fieldBody = null;
      if (p.type === 'multi_state' && Array.isArray(p.options)) {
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
              const errElRef = errRefs.get(p.name);
              if (errElRef) errElRef.hidden = true;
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
        fieldBody = el(
          'div',
          { class: 'state-multi-box' },
          searchEl,
          listEl,
          el('div', { class: 'state-multi-summary' }, countEl, clearBtn),
          chipsEl
        );
      } else if (p.type === 'checkbox') {
        const chkErr = el('span', { class: 'field-error', hidden: true });
        const chk = el('input', {
          id,
          type: 'checkbox',
          required: p.required,
          onChange: () => {
            chkErr.hidden = true;
          },
        });
        fieldRefs.set(p.name, chk);
        errRefs.set(p.name, chkErr);
        if (service.slug === 'vehicle-puc-request' && p.name === 'terms_accepted') {
          fieldsContainer.appendChild(
            el(
              'div',
              { class: 'terms-panel' },
              el(
                'div',
                { class: 'terms-head' },
                el('span', { class: 'terms-title', text: 'Terms & Disclaimer' }),
                el('span', { class: 'badge badge-info mono', text: '6 terms' })
              ),
              el(
                'div',
                { class: 'terms-box', tabindex: '0', 'aria-label': 'PUC Terms and Disclaimer' },
                el(
                  'ol',
                  { class: 'terms-list' },
                  ...[
                    'OTP verification is mandatory for this service. The OTP will be sent by our Team manually, and our representative will contact the customer directly.',
                    'The vehicle must have a valid Mobile Number linked to it.',
                    'PUC will be done in 1 hour or less; in some cases it can take time.',
                    'Please ensure the vehicle number, mobile number and photos are accurate and readable before submitting.',
                    'After submitting the request, you can check the application status through the portal.',
                    'Submission of the application does not guarantee approval and remains subject to verification and acceptance by the relevant authority/portal.',
                  ].map((t, idx) => el('li', { class: 'terms-item' }, el('span', { class: 'terms-num', text: String(idx + 1) }), el('span', { text: t })))
                )
              ),
              el('div', {
                class: 'banner banner-warn',
                role: 'note',
                style: 'margin:0;font-size:13px;',
                text: 'Important: If the customer does not receive or respond to the verification call, our representative may reject the submitted data/service request.',
              }),
              el('label', { class: 'terms-consent', for: id }, chk, el('span', { text: p.label })),
              chkErr
            )
          );
        } else {
          fieldsContainer.appendChild(
            el(
              'div',
              { class: 'field', style: 'grid-column:1 / -1;' },
              el('label', { class: 'terms-consent', for: id }, chk, el('span', { text: p.label })),
              chkErr
            )
          );
        }
        continue;
      } else if (p.type === 'select' && Array.isArray(p.options)) {
        input = el(
          'select',
          { id, class: 'select', required: p.required },
          el('option', { value: '', text: `Select ${p.label}` }),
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
        input = el('input', {
          id,
          type: 'file',
          accept: 'image/jpeg,image/png',
          required: p.required,
        });
        input.addEventListener('change', async (e) => {
          const errEl = errRefs.get(p.name);
          if (errEl) errEl.hidden = true;
          const file = e.target.files?.[0];
          if (!file) {
            fileDataMap.delete(p.name);
            return;
          }
          try {
            const compressed = await compressImageForService(file);
            fileDataMap.set(p.name, compressed);
          } catch (err) {
            fileDataMap.delete(p.name);
            e.target.value = '';
            if (errEl) {
              errEl.textContent = err.message;
              errEl.hidden = false;
            }
          }
        });
      } else {
        input = el('input', {
          id,
          class: `input${p.sensitive || p.type === 'number' ? ' mono' : ''}`,
          type: p.type === 'number' ? 'number' : 'text',
          autocomplete: 'off',
          placeholder: p.placeholder || '',
          maxlength: p.maxLength || 120,
          required: p.required,
        });
      }

      const errEl = el('span', { class: 'field-error', hidden: true });
      fieldRefs.set(p.name, input);
      errRefs.set(p.name, errEl);

      fieldsContainer.appendChild(
        el(
          'div',
          { class: 'field', style: p.type === 'textarea' || p.type === 'file' || p.type === 'multi_state' ? 'grid-column:1 / -1;' : '' },
          el('label', { class: 'field-label', for: id, text: `${p.label}${p.required && p.name !== 'card_type' ? ' *' : ''}` }),
          fieldBody || input,
          errEl
        )
      );
    }

    const isCallback = service.customFlow === 'manual_callback';
    const isPuc = service.slug === 'vehicle-puc-request';
    const submitBtn = el('button', {
      type: 'submit',
      class: 'btn btn-primary btn-lg btn-block',
      disabled: needsTopup,
      text: needsTopup
        ? `Insufficient Balance (Need ${formatInr(price)})`
        : isPuc
          ? `Pay ${formatInr(price > 0 ? price : 120)}`
          : isCallback
            ? price > 0
              ? `Pay ${formatInr(price)} & Request Callback`
              : service.slug === 'traffic-rto-challan'
                ? 'Submit Challan Request'
                : "Request Insurance (We'll contact within 1 hour)"
            : price > 0
              ? `Pay ${formatInr(price)} & Submit`
              : 'Run Free Service Check',
    });

    const form = el(
      'form',
      {
        class: 'stack',
        onSubmit: async (e) => {
          e.preventDefault();
          banner.hidden = true;
          for (const er of errRefs.values()) er.hidden = true;

          const params = {};
          for (const p of service.params) {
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

          submitBtn.disabled = true;
          try {
            const res = await request(`/api/services/${encodeURIComponent(service.slug)}/execute`, {
              method: 'POST',
              body: { params },
            });
            if (typeof res.data.wallet_balance_inr === 'number') {
              catalogState.hooks.onBalanceUpdate(res.data.wallet_balance_inr);
            }
            toast(
              service.slug === 'traffic-rto-challan'
                ? "Request pending! We'll upload your challan amount & state shortly."
                : isCallback
                  ? "Request submitted! We'll contact you within an hour."
                  : `${service.name} completed!`,
              'success',
              5500
            );
            loadServiceOrders();
            openServiceResultModal(service, res.data.order);
          } catch (err) {
            if (err.data && typeof err.data.wallet_balance_inr === 'number') {
              catalogState.hooks.onBalanceUpdate(err.data.wallet_balance_inr);
            }
            if (err.field && errRefs.has(err.field)) {
              const er = errRefs.get(err.field);
              er.textContent = err.message;
              er.hidden = false;
            } else {
              banner.textContent = err.message;
              banner.hidden = false;
            }
            loadServiceOrders();
          } finally {
            submitBtn.disabled = false;
          }
        },
      },
      banner,
      fieldsContainer,
      submitBtn,
      isPuc && !needsTopup
        ? el('p', { class: 'field-hint', style: 'text-align:center;margin:-6px 0 0;', text: "We'll contact within 1 hour" })
        : null
    );

    const topNotice = needsTopup
      ? el(
          'div',
          { class: 'banner banner-warn row-between' },
          el('span', {}, `Wallet balance ${formatInr(bal)} is below ${formatInr(price)}.`),
          el('button', {
            type: 'button',
            class: 'btn btn-primary btn-sm',
            text: 'Add Money (Min ₹500)',
            onClick: () => {
              closeModal();
              catalogState.hooks.onOpenWallet();
            },
          })
        )
      : isCallback
        ? el(
            'div',
            { class: 'banner banner-warn row-between' },
            el(
              'span',
              {},
              service.slug === 'traffic-rto-challan'
                ? "Submit vehicle & mobile number. We'll manually upload your challan amount & state — pay from wallet & download."
                : service.slug === 'vehicle-puc-request'
                  ? "We'll contact you within an hour for OTP verification."
                  : "We'll contact you within an hour with quote & policy details."
            ),
            el('span', { class: 'mono', style: 'font-weight:700;', text: price > 0 ? formatInr(price) : 'Free Request' })
          )
        : el(
            'div',
            { class: 'banner banner-info row-between' },
            el('span', {}, service.categoryName, ' • ', el('strong', { text: service.responseType.toUpperCase() })),
            el('span', { class: 'mono', style: 'font-weight:700;', text: `${formatPrice(price)} · Wallet ${formatInr(bal)}` })
          );

    openModal({
      title: service.name,
      subtitle: service.shortDesc,
      wide: true,
      bodyNodes: [
        topNotice,
        service.notes ? el('div', { class: 'field-hint', text: `Note: ${service.notes}` }) : null,
        form,
      ].filter(Boolean),
    });
  }

  async function loadServiceOrders() {
    if (!catalogState.hooks.isAuthenticated()) return;
    try {
      const res = await request('/api/services/orders');
      catalogState.serviceOrders = res.data.orders || [];
      renderServiceOrdersTable();
    } catch {
      // Quiet during background refresh.
    }
  }

  function matchesServiceBucket(row, filterKey) {
    if (!filterKey || filterKey === 'ALL') return true;
    const st = String(row?.status || '').toUpperCase();
    if (filterKey === 'GROUP_PENDING') return st === 'SUBMITTING' || st === 'PENDING';
    if (filterKey === 'GROUP_PROCESSING') return st === 'PROCESSING';
    if (filterKey === 'GROUP_APPROVED') return st === 'SUCCESS';
    if (filterKey === 'GROUP_REJECTED') return st === 'FAILED' || st === 'REFUNDED';
    return true;
  }

  function syncServiceHistoryPills() {
    const all = catalogState.serviceOrders;
    const count = (k) => all.filter((r) => matchesServiceBucket(r, k)).length;
    const set = (id, v) => {
      const n = $(id);
      if (n) n.textContent = String(v);
    };
    set('svcHistPillAll', all.length);
    set('svcHistPillPending', count('GROUP_PENDING'));
    set('svcHistPillProcessing', count('GROUP_PROCESSING'));
    set('svcHistPillApproved', count('GROUP_APPROVED'));
    set('svcHistPillRejected', count('GROUP_REJECTED'));
    document.querySelectorAll('[data-svc-history-pill]').forEach((pill) => {
      const active = pill.getAttribute('data-svc-history-pill') === catalogState.serviceStatusFilter;
      pill.classList.toggle('is-active', active);
      pill.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function renderServiceOrdersTable() {
    const container = $('serviceOrdersTableContainer');
    if (!container) return;
    clear(container);
    const cnt = $('serviceOrdersTabCount');
    if (cnt) cnt.textContent = String(catalogState.serviceOrders.length);
    syncServiceHistoryPills();

    if (!catalogState.serviceOrders.length) {
      container.appendChild(
        renderEmptyState({
          iconPaths: ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z', 'M14 2v6h6'],
          title: 'No service requests yet',
          description: 'Open any service category to run Aadhaar, PAN, Vehicle, Voter, Bank, Challan, or PDF downloads.',
        })
      );
      return;
    }

    const filteredOrders = catalogState.serviceOrders.filter((o) =>
      matchesServiceBucket(o, catalogState.serviceStatusFilter)
    );
    if (!filteredOrders.length) {
      const emptyMap = {
        GROUP_PENDING: {
          tone: 'pending',
          title: 'No pending requests',
          description: 'No quick-service requests are currently pending.',
          iconPaths: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 6v6l4 2'],
        },
        GROUP_PROCESSING: {
          tone: 'processing',
          title: 'No processing requests',
          description: 'Nothing is currently in progress. Live updates refresh every 15 seconds.',
          iconPaths: ['M21 12a9 9 0 1 1-6.219-8.56', 'M12 8v4l2.5 1.5'],
        },
        GROUP_APPROVED: {
          tone: 'approved',
          title: 'No approved requests',
          description: 'Completed service requests and downloads will appear here.',
          iconPaths: ['M22 11.08V12a10 10 0 1 1-5.93-9.14', 'M22 4L12 14.01l-3-3'],
        },
        GROUP_REJECTED: {
          tone: 'rejected',
          title: 'No rejected requests',
          description: 'None of your quick-service requests were rejected or refunded.',
          iconPaths: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M15 9l-6 6M9 9l6 6'],
        },
      };
      const spec = emptyMap[catalogState.serviceStatusFilter] || {
        tone: 'neutral',
        title: 'No matching requests',
        description: 'No quick-service requests match the selected filter right now.',
        iconPaths: ['M11 3a8 8 0 1 0 0 16 8 8 0 0 0 0-16z', 'M21 21l-4.35-4.35'],
      };
      container.appendChild(
        renderEmptyState({
          iconPaths: spec.iconPaths,
          tone: spec.tone,
          title: spec.title,
          description: spec.description,
          ctaLabel: 'Show All Requests',
          ctaVariant: 'secondary',
          onCta: () => {
            catalogState.serviceStatusFilter = 'ALL';
            renderServiceOrdersTable();
          },
        })
      );
      return;
    }

    const wrap = el('div', { class: 'table-wrap' });
    const tbl = el('table');
    tbl.appendChild(
      el('thead', {}, el('tr', {}, ['Code', 'Service', 'Input Summary', 'Amount', 'Status', 'Actions'].map((h) => el('th', { text: h }))))
    );
    const tbody = el('tbody');
    const svcPreview = sliceForPreview(filteredOrders, { expanded: catalogState.serviceOrdersExpanded, limit: 5 });
    for (const o of svcPreview.visible) {
      const safeExtUrl = (rd) => {
        if (!rd || typeof rd !== 'object') return null;
        for (const k of ['pdf_url', 'udyam_certificate_url', 'download_url']) {
          if (typeof rd[k] !== 'string') continue;
          try {
            const u = new URL(rd[k]);
            if (u.protocol === 'https:') return u.toString();
          } catch {
            // Ignore malformed URL.
          }
        }
        return null;
      };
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
        const bal = Number(catalogState.hooks.getWalletBalance() || 0);
        if (bal >= payAmt) {
          const payBtn = el('button', {
            type: 'button',
            class: 'btn btn-download-success btn-sm',
            text: `Pay ${formatInr(payAmt)}`,
            onClick: async () => {
              payBtn.disabled = true;
              try {
                const payRes = await request(`/api/services/orders/${o.id}/pay-challan`, { method: 'POST' });
                if (typeof payRes.data.wallet_balance_inr === 'number') {
                  catalogState.hooks.onBalanceUpdate(payRes.data.wallet_balance_inr);
                }
                toast(`Challan payment of ${formatInr(payAmt)} successful!`, 'success', 5000);
                loadServiceOrders();
              } catch (err) {
                toast(err.message || 'Payment failed.', 'danger', 5500);
                payBtn.disabled = false;
              }
            },
          });
          statusGroup.appendChild(payBtn);
        } else {
          statusGroup.appendChild(
            el('button', {
              type: 'button',
              class: 'btn btn-primary btn-sm',
              text: 'Top Up to Pay',
              onClick: () => catalogState.hooks.onOpenWallet(),
            })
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
      } else {
        const ext = safeExtUrl(o.response_data);
        if (ext) {
          statusGroup.appendChild(
            el('a', {
              class: 'btn btn-download-success btn-sm',
              href: ext,
              target: '_blank',
              rel: 'noopener noreferrer',
              text: 'Download',
            })
          );
        }
      }
      statusGroup.appendChild(statusBadge(o.status));

      const actions = el('div', { class: 'cell-actions' });
      if (isChallan && o.has_preview) {
        actions.appendChild(
          el('button', {
            type: 'button',
            class: 'btn btn-secondary btn-sm',
            text: 'View Proof',
            onClick: () =>
              openModal({
                title: `Challan Price Proof — ${o.order_code}`,
                subtitle: o.challan_amount_inr !== null
                  ? `Challan ${formatInr(o.challan_amount_inr)} + Service ${formatInr(o.service_charge_inr || 0)} = Total ${formatInr(o.total_amount_inr ?? o.price_charged_inr)}`
                  : o.service_name,
                bodyNodes: [
                  el('img', {
                    class: 'challan-preview-img',
                    src: `/api/services/orders/${o.id}/challan-preview`,
                    alt: `Challan price proof for ${o.order_code}`,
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
      actions.appendChild(
        el('button', {
          type: 'button',
          class: 'btn btn-secondary btn-sm',
          text: 'View',
          onClick: () => {
            const def = findServiceBySlug(o.service_slug) || { name: o.service_name, slug: o.service_slug };
            openServiceResultModal(def, o);
          },
        })
      );

      tbody.appendChild(
        el(
          'tr',
          {},
          el('td', { class: 'mono', style: 'font-weight:700;white-space:nowrap;', text: o.order_code }),
          el('td', { style: 'font-weight:500;', text: o.service_name }),
          el('td', {}, renderInputChips(o.request_summary, isChallan && o.challan_state && !/(?:^|[•·]\s*)states=/i.test(String(o.request_summary || '')) ? [['Challan State', o.challan_state]] : [])),
          isChallan && o.challan_stage !== 'AWAITING_QUOTE' && o.challan_amount_inr !== null
            ? el(
                'td',
                {},
                el(
                  'div',
                  { class: 'cell-stack' },
                  el('span', { class: 'mono', style: 'font-weight:700;white-space:nowrap;', text: formatPrice(o.total_amount_inr ?? o.price_charged_inr) }),
                  el('span', { class: 'cell-sub mono', style: 'white-space:nowrap;', text: `Challan ${formatInr(o.challan_amount_inr)} + Service ${formatInr(o.service_charge_inr || 0)}` })
                )
              )
            : el('td', { class: 'mono', style: 'font-weight:500;white-space:nowrap;', text: isChallan && o.challan_stage === 'AWAITING_QUOTE' ? 'Pending Quote' : formatPrice(o.total_amount_inr ?? o.price_charged_inr) }),
          el('td', {}, statusGroup),
          el('td', {}, actions)
        )
      );
    }
    tbl.appendChild(tbody);
    wrap.appendChild(tbl);
    enableMobileCards(wrap);
    container.appendChild(wrap);
    const svcFooter = svcPreview.hasMore
      ? renderViewAllFooter({
          total: svcPreview.total,
          visibleCount: svcPreview.visible.length,
          expanded: catalogState.serviceOrdersExpanded,
          label: 'runs',
          scrollTarget: $('dashPanelServiceHistory'),
          onToggle: (next) => {
            catalogState.serviceOrdersExpanded = next;
            renderServiceOrdersTable();
          },
        })
      : null;
    if (svcFooter) container.appendChild(svcFooter);
  }

  function findServiceBySlug(slug) {
    if (!catalogState.catalog) return null;
    for (const cat of catalogState.catalog.categories) {
      const found = cat.services.find((s) => s.slug === slug);
      if (found) return found;
    }
    return null;
  }

  function setSearchQuery(q) {
    catalogState.searchQuery = String(q || '');
    renderCategoriesAccordion('serviceCategoriesList');
    renderCategoriesAccordion('publicServiceCategoriesList');
  }

  function fetchSharedCatalog(refresh) {
    if (window.SDServicesNav && typeof window.SDServicesNav.fetchCatalogOnce === 'function') {
      return window.SDServicesNav.fetchCatalogOnce({ refresh });
    }
    return request('/api/services/catalog').then((res) => res.data);
  }

  async function initCatalog(hooks) {
    if (hooks) catalogState.hooks = { ...catalogState.hooks, ...hooks };
    try {
      const data = await fetchSharedCatalog(false);
      if (data) {
        catalogState.catalog = data;
        const totalBadge = $('catalogTotalBadge');
        if (totalBadge) {
          totalBadge.textContent = `${data.totalCategories} Categories · ${data.totalServices} Services`;
        }
        renderCategoriesAccordion('serviceCategoriesList', { animateList: true });
        renderCategoriesAccordion('publicServiceCategoriesList', { animateList: true });
        renderFeaturedServices('featuredServicesGrid');
        renderFeaturedServices('publicFeaturedServicesGrid');
      }
    } catch {
      // Quiet fallback if offline.
    }
    const catSearch = $('catalogSearchInput');
    if (catSearch) {
      catSearch.addEventListener('input', () => setSearchQuery(catSearch.value));
    }
    document.querySelectorAll('[data-svc-history-pill]').forEach((pill) => {
      pill.addEventListener('click', () => {
        catalogState.serviceStatusFilter = pill.getAttribute('data-svc-history-pill') || 'ALL';
        renderServiceOrdersTable();
      });
    });
    if (catalogState.hooks.isAuthenticated()) {
      loadServiceOrders();
    }
  }

  window.SDCatalog = {
    init: initCatalog,
    setSearchQuery,
    loadServiceOrders,
    refreshPrices: async () => {
      try {
        const data = await fetchSharedCatalog(true);
        if (data) {
          catalogState.catalog = data;
          renderCategoriesAccordion('serviceCategoriesList');
          renderFeaturedServices('featuredServicesGrid');
        }
      } catch {
        // Ignore.
      }
    },
    openServiceBySlug: (slug) => {
      const svc = findServiceBySlug(slug);
      if (svc) openServiceModal(svc);
    },
  };
})();
