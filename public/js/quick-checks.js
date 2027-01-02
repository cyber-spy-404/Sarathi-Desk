/* Pre-Login Quick Checks: Check Challan & Check Insurance (CSP-safe, zero innerHTML) */
(function () {
  const { el, clear, setFieldError, openModal, closeModal } = window.SDUi || {};
  if (!el || !openModal) return;

  const $ = (id) => document.getElementById(id);
  const MAX_RC_BYTES = 4 * 1024 * 1024;
  const ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'application/pdf']);

  let activeKind = null;
  let rcDataUri = null;
  let rcFileMeta = null;

  function normalizePlate(raw) {
    return String(raw || '').trim().toUpperCase().replace(/\s+/g, ' ');
  }

  function normalizePhone(raw) {
    let digits = String(raw || '').replace(/\D/g, '');
    if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
    else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
    return digits;
  }

  function formatBytes(n) {
    const bytes = Number(n || 0);
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function showBanner(id, msg) {
    const node = $(id);
    if (!node) return;
    if (!msg) {
      node.hidden = true;
      node.textContent = '';
      return;
    }
    node.textContent = msg;
    node.hidden = false;
  }

  function isTouchLikeDevice() {
    if (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse), (hover: none)').matches) {
      return true;
    }
    return navigator.maxTouchPoints > 0 && window.innerWidth <= 900;
  }

  function setActiveService(kind, { focusInput = false, returnFocusTo = null } = {}) {
    activeKind = kind === 'challan' || kind === 'insurance' ? kind : null;
    const isChallan = activeKind === 'challan';
    const isInsurance = activeKind === 'insurance';
    const tabC = $('qcTabChallan');
    const tabI = $('qcTabInsurance');
    const panelC = $('qcPanelChallan');
    const panelI = $('qcPanelInsurance');
    if (!tabC || !tabI || !panelC || !panelI) return;

    tabC.classList.toggle('is-active', isChallan);
    tabC.setAttribute('aria-expanded', isChallan ? 'true' : 'false');
    tabI.classList.toggle('is-active', isInsurance);
    tabI.setAttribute('aria-expanded', isInsurance ? 'true' : 'false');
    panelC.hidden = !isChallan;
    panelI.hidden = !isInsurance;

    if (focusInput && activeKind) {
      const targetPanel = isChallan ? panelC : panelI;
      if (!isTouchLikeDevice()) {
        const firstInput = isChallan ? $('qcChallanVehicle') : $('qcInsVehicle');
        if (firstInput) firstInput.focus({ preventScroll: true });
      }
      targetPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } else if (returnFocusTo) {
      const backBtn = returnFocusTo === 'insurance' ? tabI : tabC;
      backBtn.focus({ preventScroll: true });
    }
  }

  async function readFileAsDataUri(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Could not read the selected file.'));
      reader.readAsDataURL(file);
    });
  }

  async function compressImageIfNeeded(file) {
    const dataUri = await readFileAsDataUri(file);
    if (file.type === 'application/pdf' || file.size <= 750 * 1024) {
      return { dataUri, sizeBytes: file.size, mimeType: file.type };
    }
    const img = await new Promise((resolve, reject) => {
      const elImg = new Image();
      elImg.onload = () => resolve(elImg);
      elImg.onerror = () => reject(new Error('Could not decode image file.'));
      elImg.src = dataUri;
    });
    const maxDim = 1600;
    const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return { dataUri, sizeBytes: file.size, mimeType: file.type };
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    let q = 0.86;
    let out = canvas.toDataURL('image/jpeg', q);
    while (out.length * 0.75 > 1600 * 1024 && q > 0.45) {
      q = Math.max(0.45, q - 0.1);
      out = canvas.toDataURL('image/jpeg', q);
    }
    return { dataUri: out, sizeBytes: Math.round(out.length * 0.75), mimeType: 'image/jpeg' };
  }

  function renderFilePreview() {
    const preview = $('qcInsFilePreview');
    const drop = $('qcInsDropzone');
    if (!preview || !drop) return;
    clear(preview);
    if (!rcDataUri || !rcFileMeta) {
      preview.hidden = true;
      drop.hidden = false;
      return;
    }
    drop.hidden = true;
    preview.hidden = false;
    const isPdf = rcFileMeta.mimeType === 'application/pdf';
    const thumbNode = isPdf
      ? el(
          'span',
          { class: 'qc-file-thumb is-pdf', 'aria-hidden': 'true' },
          el('span', { text: 'PDF' })
        )
      : (() => {
          const img = el('img', {
            class: 'qc-file-thumb',
            src: rcDataUri,
            alt: 'Uploaded RC preview',
          });
          img.addEventListener('error', () => {
            const fallback = el(
              'span',
              { class: 'qc-file-thumb is-pdf', 'aria-hidden': 'true' },
              el('span', { text: 'IMG' })
            );
            img.replaceWith(fallback);
          });
          return img;
        })();

    preview.appendChild(
      el(
        'div',
        { class: 'qc-file-info' },
        thumbNode,
        el(
          'div',
          { class: 'qc-file-meta' },
          el('span', { class: 'qc-file-name', text: rcFileMeta.name }),
          el('span', { class: 'qc-file-size tabular', text: `${isPdf ? 'PDF' : 'Image'} · ${formatBytes(rcFileMeta.sizeBytes)}` })
        )
      )
    );
    preview.appendChild(
      el('button', {
        type: 'button',
        class: 'btn btn-ghost btn-sm',
        text: 'Remove',
        onClick: () => {
          rcDataUri = null;
          rcFileMeta = null;
          const inp = $('qcInsRcInput');
          if (inp) inp.value = '';
          renderFilePreview();
        },
      })
    );
  }

  async function handleRcFile(file) {
    setFieldError('qcInsRcError', '');
    if (!file) {
      rcDataUri = null;
      rcFileMeta = null;
      renderFilePreview();
      return;
    }
    if (!ALLOWED_MIMES.has(file.type)) {
      rcDataUri = null;
      rcFileMeta = null;
      renderFilePreview();
      setFieldError('qcInsRcError', 'Upload a valid JPG, PNG, or PDF file.');
      return;
    }
    if (file.size > MAX_RC_BYTES && file.type === 'application/pdf') {
      rcDataUri = null;
      rcFileMeta = null;
      renderFilePreview();
      setFieldError('qcInsRcError', 'RC PDF must be 4 MB or smaller.');
      return;
    }
    try {
      const processed = await compressImageIfNeeded(file);
      if (processed.sizeBytes > MAX_RC_BYTES) {
        setFieldError('qcInsRcError', 'RC image exceeds the 4 MB limit after compression.');
        return;
      }
      rcDataUri = processed.dataUri;
      rcFileMeta = { name: file.name || 'rc-document', mimeType: processed.mimeType, sizeBytes: processed.sizeBytes };
      renderFilePreview();
    } catch (err) {
      rcDataUri = null;
      rcFileMeta = null;
      renderFilePreview();
      setFieldError('qcInsRcError', err?.message || 'Could not process the uploaded file.');
    }
  }

  function showWhatsAppConfirmModal(reqData) {
    const isChallan = reqData.kind === 'challan';
    const checkIcon = el(
      'div',
      { class: 'qc-confirm-icon', 'aria-hidden': 'true' },
      (() => {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('width', '28');
        svg.setAttribute('height', '28');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '2.4');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        const p1 = document.createElementNS(ns, 'path');
        p1.setAttribute('d', 'M22 11.08V12a10 10 0 1 1-5.93-9.14');
        const p2 = document.createElementNS(ns, 'polyline');
        p2.setAttribute('points', '22 4 12 14.01 9 11.01');
        svg.appendChild(p1);
        svg.appendChild(p2);
        return svg;
      })()
    );

    const kv = el(
      'div',
      { class: 'svc-result-kv' },
      el('span', { class: 'kv-key', text: 'Reference Code' }),
      el('span', { class: 'kv-val mono tabular', text: reqData.request_code }),
      el('span', { class: 'kv-key', text: 'Check Type' }),
      el('span', { class: 'kv-val', text: isChallan ? 'Check Challan' : 'Insurance' }),
      el('span', { class: 'kv-key', text: 'Vehicle Number' }),
      el('span', { class: 'kv-val mono', text: reqData.vehicle_number }),
      el('span', { class: 'kv-key', text: isChallan ? 'WhatsApp' : 'Mobile / WhatsApp' }),
      el('span', { class: 'kv-val mono tabular', text: reqData.phone_masked }),
      reqData.has_rc ? el('span', { class: 'kv-key', text: 'RC Document' }) : null,
      reqData.has_rc ? el('span', { class: 'kv-val', text: 'Uploaded securely' }) : null
    );

    openModal({
      title: 'Request Submitted!',
      subtitle: "We'll contact you shortly on WhatsApp.",
      bodyNodes: [
        el(
          'div',
          { class: 'qc-confirm-hero' },
          checkIcon,
          el('p', {
            class: 'qc-confirm-lead',
            text: "We'll contact you shortly at WhatsApp with your vehicle status and details.",
          })
        ),
        kv,
      ],
      footerNodes: [
        el('button', {
          type: 'button',
          class: 'btn btn-primary btn-lg',
          text: 'Done',
          onClick: () => closeModal(),
        }),
      ],
    });
  }

  async function submitLead({ kind, vehicleNumber, phone, rcDocument, honeypot, btn, bannerId, errorIds }) {
    showBanner(bannerId, '');
    setFieldError(errorIds.vehicle, '');
    setFieldError(errorIds.phone, '');
    if (errorIds.rc) setFieldError(errorIds.rc, '');

    const cleanVeh = normalizePlate(vehicleNumber);
    const cleanPhone = normalizePhone(phone);
    let invalid = false;

    if (!/^[A-Z0-9 -]{6,16}$/.test(cleanVeh) || !/[A-Z]/.test(cleanVeh) || !/\d/.test(cleanVeh)) {
      setFieldError(errorIds.vehicle, 'Enter a valid vehicle number plate (e.g. WB59D37383).');
      invalid = true;
    }
    if (!/^[6-9]\d{9}$/.test(cleanPhone)) {
      setFieldError(
        errorIds.phone,
        kind === 'challan' ? 'Enter a valid 10-digit WhatsApp number.' : 'Enter a valid 10-digit mobile number.'
      );
      invalid = true;
    }
    if (kind === 'insurance' && !rcDocument) {
      setFieldError(errorIds.rc, "Please upload the vehicle's RC photo or PDF.");
      invalid = true;
    }
    if (invalid) return;

    const origText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Submitting…';
    try {
      const res = await fetch('/api/public/quick-checks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          kind,
          vehicle_number: cleanVeh,
          phone: cleanPhone,
          rc_document: kind === 'insurance' ? rcDocument : undefined,
          website: honeypot || '',
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.status) {
        const msg = json?.error || 'Could not submit request. Please try again.';
        if (json?.field === 'vehicle_number') setFieldError(errorIds.vehicle, msg);
        else if (json?.field === 'phone') setFieldError(errorIds.phone, msg);
        else if (json?.field === 'rc_document' && errorIds.rc) setFieldError(errorIds.rc, msg);
        else showBanner(bannerId, msg);
        return;
      }

      if (kind === 'challan') {
        $('qcPanelChallan')?.reset();
      } else {
        $('qcPanelInsurance')?.reset();
        rcDataUri = null;
        rcFileMeta = null;
        renderFilePreview();
      }
      setActiveService(null);
      showWhatsAppConfirmModal(json.data.request);
    } catch {
      showBanner(bannerId, 'Network error. Please check your connection and try again.');
    } finally {
      btn.disabled = false;
      btn.textContent = origText;
    }
  }

  function init() {
    const section = $('quickCheckSection');
    if (!section) return;

    $('qcTabChallan')?.addEventListener('click', () =>
      setActiveService(activeKind === 'challan' ? null : 'challan', { focusInput: activeKind !== 'challan' })
    );
    $('qcTabInsurance')?.addEventListener('click', () =>
      setActiveService(activeKind === 'insurance' ? null : 'insurance', { focusInput: activeKind !== 'insurance' })
    );
    document.querySelectorAll('[data-qc-close]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const who = btn.getAttribute('data-qc-close');
        setActiveService(null, { returnFocusTo: who });
      });
    });

    for (const id of ['qcChallanVehicle', 'qcInsVehicle']) {
      const input = $(id);
      if (!input) continue;
      input.addEventListener('input', () => {
        const pos = input.selectionStart;
        const up = input.value.toUpperCase();
        if (input.value !== up) {
          input.value = up;
          if (pos !== null) input.setSelectionRange(pos, pos);
        }
      });
    }

    const rcInput = $('qcInsRcInput');
    rcInput?.addEventListener('change', () => {
      const file = rcInput.files && rcInput.files[0];
      handleRcFile(file || null);
    });

    const dropzone = $('qcInsDropzone');
    if (dropzone) {
      ['dragenter', 'dragover'].forEach((evt) => {
        dropzone.addEventListener(evt, (e) => {
          e.preventDefault();
          dropzone.classList.add('is-dragover');
        });
      });
      ['dragleave', 'drop'].forEach((evt) => {
        dropzone.addEventListener(evt, (e) => {
          e.preventDefault();
          dropzone.classList.remove('is-dragover');
        });
      });
      dropzone.addEventListener('drop', (e) => {
        const file = e.dataTransfer?.files && e.dataTransfer.files[0];
        if (file) handleRcFile(file);
      });
    }

    $('qcPanelChallan')?.addEventListener('submit', (e) => {
      e.preventDefault();
      submitLead({
        kind: 'challan',
        vehicleNumber: $('qcChallanVehicle')?.value,
        phone: $('qcChallanWhatsapp')?.value,
        honeypot: $('qcChallanHp')?.value,
        btn: $('qcChallanSubmitBtn'),
        bannerId: 'qcChallanBanner',
        errorIds: { vehicle: 'qcChallanVehicleError', phone: 'qcChallanWhatsappError' },
      });
    });

    $('qcPanelInsurance')?.addEventListener('submit', (e) => {
      e.preventDefault();
      submitLead({
        kind: 'insurance',
        vehicleNumber: $('qcInsVehicle')?.value,
        phone: $('qcInsMobile')?.value,
        rcDocument: rcDataUri,
        honeypot: $('qcInsHp')?.value,
        btn: $('qcInsSubmitBtn'),
        bannerId: 'qcInsuranceBanner',
        errorIds: { vehicle: 'qcInsVehicleError', phone: 'qcInsMobileError', rc: 'qcInsRcError' },
      });
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
