/* Complete All Services & All Sub-Services Directory (/services, CSP-safe, zero innerHTML) */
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

  const TYPE_BADGES = {
    pdf: { label: 'PDF', cls: 'badge-danger' },
    image: { label: 'IMAGE', cls: 'badge-info' },
    otp: { label: 'OTP', cls: 'badge-warn' },
    async: { label: 'TRACKED', cls: 'badge-info' },
    callback: { label: '1 HR CALL', cls: 'badge-warn' },
    json: { label: 'INSTANT', cls: 'badge-success' },
  };

  const TYPE_FILTERS = [
    ['all', 'All Types'],
    ['json', 'Instant'],
    ['pdf', 'PDF'],
    ['image', 'Image'],
    ['otp', 'OTP'],
    ['async', 'Tracked'],
    ['callback', '1 Hr Call'],
    ['free', 'Free'],
  ];

  const dirState = {
    catalog: null,
    categoryId: 'all',
    typeFilter: 'all',
    query: '',
  };

  function $(id) {
    return document.getElementById(id);
  }

  function formatPrice(s) {
    const n = Number(s.retailPriceInr || 0);
    if (n <= 0) return s.customFlow === 'manual_callback' ? 'Free Request' : 'Free';
    return formatInr(n);
  }

  function renderPills() {
    const typeBox = $('dirTypePills');
    const catBox = $('dirCatPills');
    const typeSel = $('dirTypeSelect');
    const catSel = $('dirCatSelect');
    clear(typeBox);
    clear(catBox);

    if (typeSel) {
      clear(typeSel);
      for (const [key, label] of TYPE_FILTERS) {
        typeSel.appendChild(el('option', { value: key, text: label }));
      }
      typeSel.value = dirState.typeFilter;
    }

    for (const [key, label] of TYPE_FILTERS) {
      typeBox.appendChild(
        el('button', {
          type: 'button',
          class: `dir-pill${dirState.typeFilter === key ? ' is-active' : ''}`,
          text: label,
          onClick: () => {
            dirState.typeFilter = key;
            renderPills();
            renderDirectory();
          },
        })
      );
    }

    const cats = dirState.catalog?.categories || [];
    if (catSel) {
      clear(catSel);
      catSel.appendChild(el('option', { value: 'all', text: `All Categories (${dirState.catalog.totalServices})` }));
      for (const c of cats) {
        catSel.appendChild(el('option', { value: c.id, text: `${c.name.replace(/ Services$/, '')} (${c.services.length})` }));
      }
      catSel.value = dirState.categoryId;
    }

    catBox.appendChild(
      el('button', {
        type: 'button',
        class: `dir-pill${dirState.categoryId === 'all' ? ' is-active' : ''}`,
        text: `All Categories (${dirState.catalog.totalServices})`,
        onClick: () => {
          dirState.categoryId = 'all';
          renderPills();
          renderDirectory();
        },
      })
    );
    for (const c of cats) {
      catBox.appendChild(
        el('button', {
          type: 'button',
          class: `dir-pill${dirState.categoryId === c.id ? ' is-active' : ''}`,
          text: `${c.name.replace(/ Services$/, '')} (${c.services.length})`,
          onClick: () => {
            dirState.categoryId = c.id;
            renderPills();
            renderDirectory();
          },
        })
      );
    }
  }

  function matchesType(s) {
    if (dirState.typeFilter === 'all') return true;
    if (dirState.typeFilter === 'free') return Number(s.retailPriceInr || 0) <= 0;
    return s.responseType === dirState.typeFilter;
  }

  function renderDirectory() {
    const container = $('dirDirectoryContainer');
    clear(container);
    const cats = dirState.catalog?.categories || [];
    const q = dirState.query.trim().toLowerCase();
    let totalShown = 0;

    for (const cat of cats) {
      if (dirState.categoryId !== 'all' && cat.id !== dirState.categoryId) continue;
      const catMatch = !q || cat.name.toLowerCase().includes(q) || cat.shortDesc.toLowerCase().includes(q);
      const services = cat.services.filter((s) => {
        if (!matchesType(s)) return false;
        if (!q || catMatch) return true;
        return (
          s.name.toLowerCase().includes(q) ||
          s.slug.toLowerCase().includes(q) ||
          s.shortDesc.toLowerCase().includes(q)
        );
      });
      if (!services.length) continue;
      totalShown += services.length;

      const grid = el('div', { class: 'subsvc-grid dir-grid' });
      for (const s of services) {
        const tm = TYPE_BADGES[s.responseType] || TYPE_BADGES.json;
        const isDisabled = !s.isEnabled;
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
              el(
                'div',
                { class: 'subsvc-head' },
                el('div', { class: 'subsvc-title', text: s.name }),
                el('span', { class: `badge ${isDisabled ? 'badge-danger' : tm.cls}`, text: isDisabled ? 'OFFLINE' : tm.label })
              ),
              el('div', { class: 'subsvc-desc', text: s.shortDesc }),
              el('div', { class: 'field-hint mono', text: `/services/${s.slug}` })
            ),
            el(
              'div',
              { class: 'subsvc-foot' },
              el('span', { class: `subsvc-price${Number(s.retailPriceInr) <= 0 ? ' is-free' : ''}`, text: formatPrice(s) }),
              el('span', { class: 'subsvc-arrow', 'aria-hidden': 'true', text: '→' })
            )
          )
        );
      }

      container.appendChild(
        el(
          'section',
          { class: 'card stack dir-group', id: `cat-${cat.id}` },
          el(
            'div',
            { class: 'dir-group-head' },
            el(
              'div',
              { class: 'row', style: 'gap:12px;align-items:center;flex-wrap:nowrap;' },
              el('span', { class: `cat-icon-box cat-color-${cat.id}`, 'aria-hidden': 'true' }, svgIcon(ICONS[cat.id] || ICONS.certificate, 20)),
              el(
                'div',
                {},
                el('h2', { class: 'card-title', text: cat.name }),
                el('p', { class: 'card-desc', text: cat.shortDesc })
              )
            ),
            el('span', { class: 'cat-count-pill', text: `${services.length} service${services.length === 1 ? '' : 's'}` })
          ),
          grid
        )
      );
    }

    if (totalShown === 0) {
      container.appendChild(
        el(
          'div',
          { class: 'card empty-state' },
          el('h3', { class: 'empty-title', text: 'No matching services' }),
          el('p', { class: 'empty-desc', text: 'Try clearing the search query or switching category/type filters.' }),
          el('button', {
            type: 'button',
            class: 'btn btn-secondary btn-sm',
            text: 'Reset Filters',
            onClick: () => {
              dirState.categoryId = 'all';
              dirState.typeFilter = 'all';
              dirState.query = '';
              $('dirSearchInput').value = '';
              renderPills();
              renderDirectory();
            },
          })
        )
      );
    }
  }

  document.addEventListener('DOMContentLoaded', async () => {
    try {
      const [meRes, catRes] = await Promise.all([
        request('/api/auth/me'),
        window.SDServicesNav ? window.SDServicesNav.fetchCatalogOnce() : request('/api/services/catalog').then((r) => r.data),
      ]);
      if (meRes.data?.authenticated) {
        setCsrfToken(meRes.data.csrf_token);
        $('dirWalletPill').hidden = false;
        $('dirWalletBalance').textContent = formatInr(meRes.data.user.wallet_balance_inr || 0);
        const logoutBtn = $('dirLogoutBtn');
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
        if (window.SDServicesNav) window.SDServicesNav.setUser(meRes.data.user);
      } else {
        $('dirSignInLink').hidden = false;
        if (window.SDServicesNav) window.SDServicesNav.setUser(null);
      }

      const initQ = new URLSearchParams(window.location.search).get('q') || '';
      if (initQ) {
        dirState.query = initQ;
        const sInp = $('dirSearchInput');
        if (sInp) sInp.value = initQ;
      }

      dirState.catalog = catRes;
      $('dirLoading').hidden = true;
      if (catRes) {
        $('dirCountBadge').textContent = `${catRes.totalCategories} Categories · ${catRes.totalServices} Sub-Services`;
        renderPills();
        renderDirectory();
      }
    } catch {
      $('dirLoading').hidden = true;
    }

    const searchInput = $('dirSearchInput');
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        dirState.query = searchInput.value;
        renderDirectory();
      });
    }

    const typeSel = $('dirTypeSelect');
    if (typeSel) {
      typeSel.addEventListener('change', () => {
        dirState.typeFilter = typeSel.value || 'all';
        renderPills();
        renderDirectory();
      });
    }

    const catSel = $('dirCatSelect');
    if (catSel) {
      catSel.addEventListener('change', () => {
        dirState.categoryId = catSel.value || 'all';
        renderPills();
        renderDirectory();
      });
    }
  });
})();
