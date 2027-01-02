/* Shared All-Services Slide-Over Sidebar Drawer, Desktop Mega-Menu & Live Search
 * CSP-safe (zero innerHTML). Works across /, /services, and /services/:slug.
 */
(function () {
  const { request, setCsrfToken } = window.SDApi;
  const { el, clear, formatInr, svgIcon } = window.SDUi;

  const ICONS = {
    'll-exam': ['M12 15a5 5 0 1 0 0-10 5 5 0 0 0 0 10z', 'M8.5 14.5L7 22l5-3 5 3-1.5-7.5'],
    'driving-licence': ['M5 17h14v-5l-2-5H7l-2 5v5z', 'M7.5 17a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM16.5 17a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z'],
    aadhaar: ['M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', 'M9 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM14 9h4M14 13h4'],
    pan: ['M6 4h11M6 9h11M9 4c4 0 5 5 0 5H6l8 11'],
    vehicle: ['M5 16a3 3 0 1 0 6 0 3 3 0 0 0-6 0zM15 16a3 3 0 1 0 6 0 3 3 0 0 0-6 0z', 'M10 16h5l-2-7h-4'],
    'voter-id': ['M12 3a6 6 0 0 1 6 6c0 4-6 8-6 8s-6-4-6-8a6 6 0 0 1 6-6z', 'M9 9l2 2 4-4'],
    'ration-card': ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z', 'M14 2v6h6M8 13h8'],
    bank: ['M3 10l9-6 9 6H3z', 'M5 10v8M19 10v8M3 18h18'],
    upi: ['M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4z', 'M14 14h3v3h-3zM18 18h2v2h-2z'],
    uan: ['M4 7h16v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7z', 'M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2'],
    ayushman: ['M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z', 'M12 8v8M8 12h8'],
    farmer: ['M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.5 19 2c1 2 2 4.2 2 8 0 5.5-4.8 10-10 10z'],
    business: ['M3 21h18M5 21V7l7-4 7 4v14'],
    gst: ['M5 3h14v18l-2.5-2-2.5 2-2-2-2 2-2.5-2L5 21V3z', 'M8 8h8'],
    passport: ['M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z', 'M2 12h20'],
    otp: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10z'],
    certificate: ['M12 15a5 5 0 1 0 0-10 5 5 0 0 0 0 10z'],
    utility: ['M13 2L3 14h8l-1 8 10-12h-8l1-8z'],
    'birth-certificate': ['M12 2l2.9 6.26L22 9.27l-5 4.87L18.18 21 12 17.77 5.82 21 7 14.14 2 9.27l7.1-1.01L12 2z'],
    'death-certificate': ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z'],
    insurance: ['M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z', 'M9 12l2 2 4-4'],
    puc: ['M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.5 19 2c1 2 2 4.2 2 8 0 5.5-4.8 10-10 10z', 'M8 15c2-2 4-3 7-4'],
    challan: ['M9 2h6a3 3 0 0 1 3 3v14a3 3 0 0 1-3 3H9a3 3 0 0 1-3-3V5a3 3 0 0 1 3-3z', 'M12 6a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8zM12 10.6a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8zM12 15.2a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8z'],
  };

  const UI_ICONS = {
    home: ['M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z'],
    wallet: ['M21 12V7H5a2 2 0 0 1 0-4h14v4', 'M3 5v14a2 2 0 0 0 2 2h16v-5', 'M18 12a2 2 0 0 0 0 4h4v-4z'],
    grid: ['M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z'],
    orders: ['M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2', 'M9 3h6v4H9z'],
    download: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'M7 10l5 5 5-5M12 15V3'],
    shield: ['M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z'],
    logout: ['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'M16 17l5-5-5-5M21 12H9'],
    login: ['M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4', 'M10 17l5-5-5-5M15 12H3'],
    moon: ['M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z'],
    sun: ['M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z', 'M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2'],
    chevronRight: ['M9 18l6-6-6-6'],
    close: ['M18 6L6 18M6 6l12 12'],
    search: ['M11 3a8 8 0 1 0 0 16 8 8 0 0 0 0-16z', 'M21 21l-4.35-4.35'],
    whatsapp: ['M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z'],
    telegram: ['M22 2L11 13', 'M22 2l-7 20-4-9-9-4 20-7z'],
    mail: ['M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'M22 6l-10 7L2 6'],
  };

  const TYPE_LABELS = {
    pdf: { label: 'PDF', cls: 'badge-danger' },
    image: { label: 'IMG', cls: 'badge-info' },
    otp: { label: 'OTP', cls: 'badge-warn' },
    async: { label: 'TRK', cls: 'badge-info' },
    callback: { label: '1HR', cls: 'badge-warn' },
    json: { label: 'API', cls: 'badge-success' },
  };

  let cachedCatalog = null;
  let loadPromise = null;
  let currentUser = null;

  // Mega-menu state (desktop quick dropdown)
  let panelEl = null;
  let activeTrigger = null;
  let activeCatId = null;

  // Slide-over sidebar drawer state (mobile & desktop)
  let drawerBackdrop = null;
  let drawerPanel = null;
  let drawerTrigger = null;
  let drawerOpenCatIds = new Set();
  let drawerSearchQuery = '';
  let drawerThemeLabel = null;
  let drawerAuthSlot = null;
  let drawerCatsMount = null;
  let drawerCountBadge = null;

  function fetchCatalogOnce(options) {
    const refresh = Boolean(options && options.refresh);
    if (!refresh && cachedCatalog) return Promise.resolve(cachedCatalog);
    if (refresh) {
      cachedCatalog = null;
      loadPromise = null;
    }
    if (!loadPromise) {
      loadPromise = request('/api/services/catalog')
        .then((res) => {
          cachedCatalog = res.data;
          return cachedCatalog;
        })
        .catch(() => {
          loadPromise = null;
          return null;
        });
    }
    return loadPromise;
  }

  function priceLabel(s) {
    if (s.slug === 'traffic-rto-challan') return 'Quote';
    const n = Number(s.retailPriceInr || 0);
    if (n <= 0) return s.customFlow === 'manual_callback' ? 'Call 1hr' : 'Free';
    return formatInr(n);
  }

  function getFocusable(root) {
    return Array.from(
      root.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter((n) => n.offsetParent !== null);
  }

  // ---------------------------------------------------------------------------
  // 1. Desktop 2-Column Mega-Menu ([data-services-menu-trigger])
  // ---------------------------------------------------------------------------
  function renderMegaSubservices(subsBox, titleEl, countEl, cat) {
    clear(subsBox);
    if (!cat) return;
    titleEl.textContent = cat.name;
    countEl.textContent = `${cat.services.length} sub-service${cat.services.length === 1 ? '' : 's'}`;
    for (const s of cat.services) {
      const tm = TYPE_LABELS[s.responseType] || TYPE_LABELS.json;
      subsBox.appendChild(
        el(
          'a',
          { class: 'svc-mega-sub', href: `/services/${encodeURIComponent(s.slug)}` },
          el(
            'span',
            { class: 'svc-mega-sub-main' },
            el('span', { class: 'svc-mega-sub-name', text: s.name }),
            el('span', { class: 'svc-mega-sub-desc', text: s.shortDesc })
          ),
          el(
            'span',
            { class: 'svc-mega-sub-meta' },
            el('span', { class: `badge ${s.isEnabled ? tm.cls : 'badge-danger'}`, text: s.isEnabled ? tm.label : 'OFF' }),
            el('span', { class: 'mono svc-mega-price', text: priceLabel(s) })
          )
        )
      );
    }
  }

  function ensurePanel() {
    if (panelEl) return panelEl;
    const catsCol = el('div', { class: 'svc-mega-cats', role: 'tablist', 'aria-label': 'Service categories' });
    const subsTitle = el('span', { class: 'svc-mega-subs-title', text: 'Select a category' });
    const subsCount = el('span', { class: 'badge badge-info mono', text: '—' });
    const subsGrid = el('div', { class: 'svc-mega-subs-grid' });
    const subsCol = el(
      'div',
      { class: 'svc-mega-subs' },
      el('div', { class: 'svc-mega-subs-head' }, subsTitle, subsCount),
      subsGrid
    );

    const footer = el(
      'div',
      { class: 'svc-mega-foot' },
      el('span', { class: 'field-hint', text: 'Hover or click a category on the left to jump straight to any sub-service page.' }),
      el('a', { class: 'btn btn-primary btn-sm', href: '/services', text: 'View All Services & Sub-Services →' })
    );

    panelEl = el(
      'div',
      { id: 'servicesMegaMenu', class: 'svc-mega-panel', role: 'region', 'aria-label': 'All services navigation', hidden: true },
      el('div', { class: 'svc-mega-body' }, catsCol, subsCol),
      footer
    );

    panelEl._render = (catalog) => {
      clear(catsCol);
      const cats = catalog?.categories || [];
      if (!cats.length) return;
      if (!activeCatId || !cats.some((c) => c.id === activeCatId)) {
        activeCatId = cats[0].id;
      }

      const selectCat = (cat) => {
        activeCatId = cat.id;
        catsCol.querySelectorAll('.svc-mega-cat').forEach((b) => {
          b.setAttribute('aria-selected', String(b.dataset.catId === cat.id));
        });
        renderMegaSubservices(subsGrid, subsTitle, subsCount, cat);
      };

      for (const cat of cats) {
        const btn = el(
          'button',
          {
            type: 'button',
            class: 'svc-mega-cat',
            role: 'tab',
            dataset: { catId: cat.id },
            'aria-selected': String(cat.id === activeCatId),
            onMouseEnter: () => selectCat(cat),
            onFocus: () => selectCat(cat),
            onClick: () => selectCat(cat),
          },
          el('span', { class: `svc-mega-cat-icon cat-color-${cat.id}`, 'aria-hidden': 'true' }, svgIcon(ICONS[cat.id] || ICONS.certificate, 14)),
          el('span', { class: 'svc-mega-cat-name', text: cat.name }),
          el('span', { class: 'cat-count-pill svc-mega-pill', text: String(cat.services.length) })
        );
        catsCol.appendChild(btn);
      }
      renderMegaSubservices(subsGrid, subsTitle, subsCount, cats.find((c) => c.id === activeCatId) || cats[0]);
    };

    const body = document.body;
    body.appendChild(panelEl);
    return panelEl;
  }

  function closeMenu() {
    if (panelEl) panelEl.hidden = true;
    if (activeTrigger) {
      activeTrigger.setAttribute('aria-expanded', 'false');
      activeTrigger = null;
    }
  }

  async function toggleMenu(trigger) {
    closeDrawer();
    const panel = ensurePanel();
    const isOpening = panel.hidden || activeTrigger !== trigger;
    if (!isOpening) {
      closeMenu();
      return;
    }
    if (activeTrigger) activeTrigger.setAttribute('aria-expanded', 'false');
    activeTrigger = trigger;
    trigger.setAttribute('aria-expanded', 'true');
    const catalog = await fetchCatalogOnce();
    if (catalog) panel._render(catalog);
    panel.hidden = false;
  }

  // ---------------------------------------------------------------------------
  // 2. Slide-Over Left All-Services Drawer ([data-nav-drawer-trigger])
  //    Inspired by reference sidebar: rounded-square colored icons + inline
  //    expandable sub-service accordions for all 21 categories & 84 services.
  // ---------------------------------------------------------------------------
  function syncDrawerThemeLabel() {
    if (!drawerThemeLabel) return;
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    drawerThemeLabel.textContent = isDark ? 'Light mode' : 'Night mode';
  }

  function renderDrawerAuthSlot() {
    if (!drawerAuthSlot) return;
    clear(drawerAuthSlot);
    if (currentUser) {
      drawerAuthSlot.appendChild(
        el(
          'button',
          {
            type: 'button',
            class: 'nav-drawer-item',
            onClick: async () => {
              try {
                await request('/api/auth/logout', { method: 'POST' });
              } catch {
                // Ignore network failure during logout.
              }
              setCsrfToken(null);
              currentUser = null;
              window.location.href = '/';
            },
          },
          el('span', { class: 'nav-drawer-icon is-danger', 'aria-hidden': 'true' }, svgIcon(UI_ICONS.logout, 18)),
          el('span', { class: 'nav-drawer-label', text: 'Sign Out' }),
          svgIcon(UI_ICONS.chevronRight, 16)
        )
      );
    } else {
      drawerAuthSlot.appendChild(
        el(
          'a',
          { class: 'nav-drawer-item', href: '/', onClick: () => closeDrawer() },
          el('span', { class: 'nav-drawer-icon cat-color-driving-licence', 'aria-hidden': 'true' }, svgIcon(UI_ICONS.login, 18)),
          el('span', { class: 'nav-drawer-label', text: 'Sign In / Register' }),
          svgIcon(UI_ICONS.chevronRight, 16)
        )
      );
    }
  }

  function renderDrawerCategories() {
    if (!drawerCatsMount) return;
    clear(drawerCatsMount);
    const cats = cachedCatalog?.categories || [];
    if (drawerCountBadge && cachedCatalog) {
      drawerCountBadge.textContent = `${cachedCatalog.totalCategories} CATEGORIES · ${cachedCatalog.totalServices} SERVICES`;
    }
    if (!cats.length) {
      drawerCatsMount.appendChild(
        el('div', { class: 'field-hint', style: 'padding:10px 14px;', text: 'Loading all services…' })
      );
      return;
    }

    const q = drawerSearchQuery.trim().toLowerCase();
    let matchedCount = 0;

    for (const cat of cats) {
      const catMatches = !q || cat.name.toLowerCase().includes(q) || cat.shortDesc.toLowerCase().includes(q);
      const services = q
        ? cat.services.filter(
            (s) =>
              catMatches ||
              s.name.toLowerCase().includes(q) ||
              s.slug.toLowerCase().includes(q) ||
              s.shortDesc.toLowerCase().includes(q)
          )
        : cat.services;
      if (!services.length) continue;
      matchedCount += services.length;

      const isOpen = q ? true : drawerOpenCatIds.has(cat.id);
      const collapseId = `drawerCat-${cat.id}`;
      const subWrap = el('div', { class: 'nav-drawer-sublist' });

      const populateSubs = () => {
        if (subWrap.childElementCount > 0) return;
        for (const s of services) {
          const tm = TYPE_LABELS[s.responseType] || TYPE_LABELS.json;
          subWrap.appendChild(
            el(
              'a',
              {
                class: 'nav-drawer-sublink',
                href: `/services/${encodeURIComponent(s.slug)}`,
                onClick: () => closeDrawer(),
              },
              el('span', { class: 'nav-drawer-subname', text: s.name }),
              el(
                'span',
                { class: 'nav-drawer-submeta' },
                el('span', { class: `badge ${s.isEnabled ? tm.cls : 'badge-danger'}`, text: s.isEnabled ? tm.label : 'OFF' }),
                el('span', { class: 'mono nav-drawer-price', text: priceLabel(s) })
              )
            )
          );
        }
      };

      if (isOpen) populateSubs();

      const collapse = el(
        'div',
        {
          id: collapseId,
          class: 'nav-drawer-collapse',
          'aria-hidden': String(!isOpen),
          inert: !isOpen,
        },
        el('div', { class: 'nav-drawer-collapse-inner' }, subWrap)
      );

      const group = el('div', { class: `nav-drawer-group${isOpen ? ' is-open' : ''}` });
      const trigger = el(
        'button',
        {
          type: 'button',
          class: 'nav-drawer-item',
          'aria-expanded': String(isOpen),
          'aria-controls': collapseId,
          onClick: () => {
            const opening = trigger.getAttribute('aria-expanded') !== 'true';
            if (opening) {
              drawerOpenCatIds.add(cat.id);
              populateSubs();
              collapse.setAttribute('aria-hidden', 'false');
              collapse.removeAttribute('inert');
              trigger.setAttribute('aria-expanded', 'true');
              window.requestAnimationFrame(() => {
                window.requestAnimationFrame(() => {
                  if (trigger.getAttribute('aria-expanded') === 'true') group.classList.add('is-open');
                });
              });
            } else {
              drawerOpenCatIds.delete(cat.id);
              trigger.setAttribute('aria-expanded', 'false');
              collapse.setAttribute('aria-hidden', 'true');
              collapse.setAttribute('inert', '');
              group.classList.remove('is-open');
            }
          },
        },
        el('span', { class: `nav-drawer-icon cat-color-${cat.id}`, 'aria-hidden': 'true' }, svgIcon(ICONS[cat.id] || ICONS.certificate, 18)),
        el('span', { class: 'nav-drawer-label', text: cat.name.replace(/ Services$/, '') }),
        el('span', { class: 'nav-drawer-count mono', text: String(services.length) }),
        svgIcon(UI_ICONS.chevronRight, 16)
      );
      trigger.lastChild.classList.add('nav-drawer-chevron');

      group.appendChild(trigger);
      group.appendChild(collapse);
      drawerCatsMount.appendChild(group);
    }

    if (matchedCount === 0) {
      drawerCatsMount.appendChild(
        el('div', { class: 'field-hint', style: 'padding:12px 14px;', text: `No service matched "${drawerSearchQuery}".` })
      );
    }
  }

  function makeQuickLink(href, iconCls, iconPaths, label) {
    return el(
      'a',
      { class: 'nav-drawer-item', href, onClick: () => closeDrawer() },
      el('span', { class: `nav-drawer-icon ${iconCls}`, 'aria-hidden': 'true' }, svgIcon(iconPaths, 18)),
      el('span', { class: 'nav-drawer-label', text: label }),
      svgIcon(UI_ICONS.chevronRight, 16)
    );
  }

  function ensureDrawer() {
    if (drawerBackdrop) return drawerBackdrop;

    drawerCountBadge = el('span', { class: 'nav-drawer-section-label', text: 'ALL SERVICES' });
    drawerCatsMount = el('div', { class: 'nav-drawer-cats' });
    drawerAuthSlot = el('div', { class: 'nav-drawer-auth-slot' });
    drawerThemeLabel = el('span', { class: 'nav-drawer-theme-text', text: 'Night mode' });

    const searchInput = el('input', {
      type: 'search',
      class: 'nav-drawer-search-input',
      placeholder: 'Search all 85 services…',
      'aria-label': 'Filter services in menu',
      onInput: (e) => {
        drawerSearchQuery = e.target.value;
        renderDrawerCategories();
      },
    });

    const closeBtn = el(
      'button',
      {
        type: 'button',
        class: 'icon-btn',
        'aria-label': 'Close navigation menu',
        onClick: () => closeDrawer(),
      },
      svgIcon(UI_ICONS.close, 18)
    );

    const themeBtn = el(
      'button',
      {
        type: 'button',
        class: 'nav-drawer-pill-btn',
        dataset: { themeToggle: '1' },
        onClick: () => {
          window.requestAnimationFrame(() => window.requestAnimationFrame(syncDrawerThemeLabel));
        },
      },
      svgIcon(UI_ICONS.moon, 16),
      drawerThemeLabel
    );

    const body = el(
      'div',
      { class: 'nav-drawer-body' },
      el(
        'div',
        { class: 'nav-drawer-quick' },
        makeQuickLink('/', 'cat-color-driving-licence', UI_ICONS.home, 'Dashboard'),
        makeQuickLink('/?tab=wallet', 'cat-color-puc', UI_ICONS.wallet, 'Add Balance'),
        makeQuickLink('/services', 'cat-color-upi', UI_ICONS.grid, 'All Services Directory')
      ),
      el(
        'div',
        { class: 'nav-drawer-search' },
        svgIcon(UI_ICONS.search, 16),
        searchInput
      ),
      el(
        'div',
        { class: 'nav-drawer-section' },
        el('span', { class: 'nav-drawer-dot', 'aria-hidden': 'true' }),
        drawerCountBadge
      ),
      drawerCatsMount,
      el(
        'div',
        { class: 'nav-drawer-section' },
        el('span', { class: 'nav-drawer-dot', 'aria-hidden': 'true' }),
        el('span', { class: 'nav-drawer-section-label', text: 'HELP & ACCOUNT' })
      ),
      el(
        'div',
        { class: 'nav-drawer-quick' },
        makeQuickLink('/?tab=orders', 'cat-color-business', UI_ICONS.orders, 'My Orders'),
        makeQuickLink('/?tab=svchistory', 'cat-color-vehicle', UI_ICONS.download, 'Service History / Downloads'),
        makeQuickLink('/?tab=security', 'cat-color-passport', UI_ICONS.shield, 'Security & QR Sessions'),
        el(
          'a',
          {
            class: 'nav-drawer-item',
            href: '/support/whatsapp',
            target: '_blank',
            rel: 'noopener noreferrer',
            onClick: () => closeDrawer(),
          },
          el('span', { class: 'nav-drawer-icon is-whatsapp', 'aria-hidden': 'true' }, svgIcon(UI_ICONS.whatsapp, 18)),
          el('span', { class: 'nav-drawer-label', text: 'WhatsApp Support' }),
          svgIcon(UI_ICONS.chevronRight, 16)
        ),
        el(
          'a',
          {
            class: 'nav-drawer-item',
            href: 'https://t.me/+GBlQorx08iZiYWJl',
            target: '_blank',
            rel: 'noopener noreferrer',
            onClick: () => closeDrawer(),
          },
          el('span', { class: 'nav-drawer-icon is-telegram', 'aria-hidden': 'true' }, svgIcon(UI_ICONS.telegram, 18)),
          el('span', { class: 'nav-drawer-label', text: 'Telegram Group' }),
          svgIcon(UI_ICONS.chevronRight, 16)
        ),
        el(
          'a',
          {
            class: 'nav-drawer-item',
            href: 'https://t.me/amarsarathiud',
            target: '_blank',
            rel: 'noopener noreferrer',
            onClick: () => closeDrawer(),
          },
          el('span', { class: 'nav-drawer-icon is-telegram', 'aria-hidden': 'true' }, svgIcon(UI_ICONS.telegram, 18)),
          el('span', { class: 'nav-drawer-label', text: 'Telegram DM (@amarsarathiud)' }),
          svgIcon(UI_ICONS.chevronRight, 16)
        )
      ),
      drawerAuthSlot,
      el('div', { class: 'nav-drawer-footer' }, themeBtn)
    );

    drawerPanel = el(
      'aside',
      {
        id: 'sdNavDrawer',
        class: 'nav-drawer-panel',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': 'All services navigation menu',
      },
      el(
        'div',
        { class: 'nav-drawer-head' },
        el(
          'a',
          { class: 'brand', href: '/', onClick: () => closeDrawer() },
          el('img', { class: 'brand-mark', src: '/favicon.svg', alt: '', width: '32', height: '32' }),
          el(
            'span',
            {},
            el('span', { class: 'brand-title', text: 'SarathiDesk' }),
            el('span', { class: 'brand-sub', text: 'All Services Menu' })
          )
        ),
        closeBtn
      ),
      body
    );

    drawerBackdrop = el(
      'div',
      {
        class: 'nav-drawer-backdrop',
        hidden: true,
        onClick: (e) => {
          if (e.target === drawerBackdrop) closeDrawer();
        },
      },
      drawerPanel
    );

    document.body.appendChild(drawerBackdrop);
    syncDrawerThemeLabel();
    renderDrawerAuthSlot();
    return drawerBackdrop;
  }

  function drawerKeydown(e) {
    if (!drawerBackdrop || drawerBackdrop.hidden) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeDrawer();
      return;
    }
    if (e.key !== 'Tab') return;
    const focusables = getFocusable(drawerPanel);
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

  async function openDrawer(trigger) {
    closeMenu();
    const bd = ensureDrawer();
    drawerTrigger = trigger || drawerTrigger;
    if (drawerTrigger) drawerTrigger.setAttribute('aria-expanded', 'true');
    syncDrawerThemeLabel();
    renderDrawerAuthSlot();
    bd.hidden = false;
    bd.classList.remove('is-closing');
    bd.classList.add('is-open');
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', drawerKeydown);

    const catalog = await fetchCatalogOnce();
    if (catalog) renderDrawerCategories();
    const isTouchLike =
      (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse), (hover: none)').matches) ||
      (navigator.maxTouchPoints > 0 && window.innerWidth <= 900);
    const preferredFocus = isTouchLike
      ? drawerPanel.querySelector('.icon-btn')
      : drawerPanel.querySelector('.nav-drawer-search-input') || drawerPanel.querySelector('.icon-btn');
    if (preferredFocus) preferredFocus.focus();
  }

  function closeDrawer() {
    if (!drawerBackdrop || drawerBackdrop.hidden) return;
    document.removeEventListener('keydown', drawerKeydown);
    document.body.style.overflow = '';
    if (drawerTrigger) {
      drawerTrigger.setAttribute('aria-expanded', 'false');
    }
    const reduced = window.SDMotion && window.SDMotion.prefersReduced();
    if (reduced) {
      drawerBackdrop.hidden = true;
      drawerBackdrop.classList.remove('is-open', 'is-closing');
    } else {
      drawerBackdrop.classList.remove('is-open');
      drawerBackdrop.classList.add('is-closing');
      window.setTimeout(() => {
        if (drawerBackdrop) {
          drawerBackdrop.hidden = true;
          drawerBackdrop.classList.remove('is-closing');
        }
      }, 170);
    }
    if (drawerTrigger && document.contains(drawerTrigger)) {
      drawerTrigger.focus();
    }
  }

  // ---------------------------------------------------------------------------
  // 3. Homepage Instant Search Dropdown (#heroSearchInput -> /services/<slug>)
  // ---------------------------------------------------------------------------
  function wireHeroSearchDropdown() {
    const input = document.getElementById('heroSearchInput');
    const resultsBox = document.getElementById('heroSearchResults');
    if (!input || !resultsBox) return;

    const hideResults = () => {
      resultsBox.hidden = true;
      clear(resultsBox);
    };

    const renderMatches = async () => {
      const q = input.value.trim().toLowerCase();
      if (q.length < 2) {
        hideResults();
        return;
      }
      const catalog = await fetchCatalogOnce();
      if (!catalog || input.value.trim().toLowerCase() !== q) return;

      const matches = [];
      for (const cat of catalog.categories || []) {
        for (const s of cat.services || []) {
          if (
            s.name.toLowerCase().includes(q) ||
            s.slug.toLowerCase().includes(q) ||
            cat.name.toLowerCase().includes(q) ||
            s.shortDesc.toLowerCase().includes(q)
          ) {
            matches.push({ cat, s });
            if (matches.length >= 8) break;
          }
        }
        if (matches.length >= 8) break;
      }

      clear(resultsBox);
      if (!matches.length) {
        resultsBox.appendChild(
          el(
            'div',
            { class: 'hero-search-empty' },
            `No services matched "${input.value.trim()}". `,
            el('a', { href: `/services?q=${encodeURIComponent(input.value.trim())}`, text: 'Open full directory →' })
          )
        );
        resultsBox.hidden = false;
        return;
      }

      for (const { cat, s } of matches) {
        const tm = TYPE_LABELS[s.responseType] || TYPE_LABELS.json;
        resultsBox.appendChild(
          el(
            'a',
            { class: 'hero-search-item', href: `/services/${encodeURIComponent(s.slug)}` },
            el('span', { class: `svc-mega-cat-icon cat-color-${cat.id}`, 'aria-hidden': 'true' }, svgIcon(ICONS[cat.id] || ICONS.certificate, 14)),
            el(
              'span',
              { class: 'hero-search-item-main' },
              el('span', { class: 'hero-search-item-name', text: s.name }),
              el('span', { class: 'hero-search-item-cat', text: cat.name })
            ),
            el(
              'span',
              { class: 'hero-search-item-meta' },
              el('span', { class: `badge ${s.isEnabled ? tm.cls : 'badge-danger'}`, text: s.isEnabled ? tm.label : 'OFF' }),
              el('span', { class: 'mono svc-mega-price', text: priceLabel(s) })
            )
          )
        );
      }

      resultsBox.appendChild(
        el(
          'a',
          { class: 'hero-search-more', href: `/services?q=${encodeURIComponent(input.value.trim())}` },
          `View all matching services for "${input.value.trim()}" →`
        )
      );
      resultsBox.hidden = false;
    };

    input.addEventListener('input', renderMatches);
    input.addEventListener('focus', () => {
      if (input.value.trim().length >= 2) renderMatches();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        hideResults();
      } else if (e.key === 'Enter' && input.value.trim()) {
        window.location.href = `/services?q=${encodeURIComponent(input.value.trim())}`;
      }
    });

    document.addEventListener('click', (e) => {
      if (resultsBox.hidden) return;
      if (resultsBox.contains(e.target) || input.contains(e.target)) return;
      hideResults();
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    const triggers = Array.from(document.querySelectorAll('[data-services-menu-trigger]'));
    triggers.forEach((btn) => {
      btn.setAttribute('aria-expanded', 'false');
      btn.setAttribute('aria-controls', 'servicesMegaMenu');
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleMenu(btn);
      });
      btn.addEventListener('mouseenter', fetchCatalogOnce, { once: true });
    });

    const drawerTriggers = Array.from(document.querySelectorAll('[data-nav-drawer-trigger]'));
    drawerTriggers.forEach((btn) => {
      btn.setAttribute('aria-expanded', 'false');
      btn.setAttribute('aria-controls', 'sdNavDrawer');
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (drawerBackdrop && !drawerBackdrop.hidden) closeDrawer();
        else openDrawer(btn);
      });
      btn.addEventListener('mouseenter', fetchCatalogOnce, { once: true });
    });

    document.addEventListener('click', (e) => {
      if (!panelEl || panelEl.hidden) return;
      if (panelEl.contains(e.target)) return;
      if (activeTrigger && activeTrigger.contains(e.target)) return;
      closeMenu();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && panelEl && !panelEl.hidden) {
        const ref = activeTrigger;
        closeMenu();
        if (ref) ref.focus();
      }
    });

    wireHeroSearchDropdown();
    // Sync theme label when toggled via header button or another tab.
    window.addEventListener('storage', (e) => {
      if (e.key === 'sarathidesk_theme') syncDrawerThemeLabel();
    });
    document.addEventListener('click', (e) => {
      if (e.target.closest && e.target.closest('[data-theme-toggle]')) {
        window.requestAnimationFrame(() => window.requestAnimationFrame(syncDrawerThemeLabel));
      }
    });
  });

  window.SDServicesNav = {
    closeMenu,
    openDrawer,
    closeDrawer,
    fetchCatalogOnce,
    setUser: (user) => {
      currentUser = user || null;
      renderDrawerAuthSlot();
    },
  };
})();