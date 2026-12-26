/* Safe fetch client with CSRF header & accessible toast manager */
(function () {
  let csrfToken = null;

  class ApiError extends Error {
    constructor(message, { status = 500, code = 500, field = null, data = null } = {}) {
      super(message);
      this.status = status;
      this.code = code;
      this.field = field;
      this.data = data;
    }
  }

  function setCsrfToken(token) {
    csrfToken = token || null;
  }

  function getCsrfToken() {
    return csrfToken;
  }

  async function request(url, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const headers = {
      Accept: 'application/json',
      ...(options.headers || {}),
    };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (method !== 'GET' && method !== 'HEAD' && csrfToken) {
      headers['X-CSRF-Token'] = csrfToken;
    }

    const res = await fetch(url, {
      method,
      headers,
      credentials: 'same-origin',
      signal: options.signal,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });

    let payload = null;
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }

    if (!res.ok || payload?.status === false) {
      throw new ApiError(payload?.error || `Request failed (${res.status})`, {
        status: res.status,
        code: payload?.code || res.status,
        field: payload?.field || null,
        data: payload?.data || null,
      });
    }
    return payload;
  }

  function ensureToastStack() {
    let stack = document.getElementById('toastStack');
    if (!stack) {
      stack = document.createElement('div');
      stack.id = 'toastStack';
      stack.className = 'toast-stack';
      stack.setAttribute('aria-live', 'polite');
      stack.setAttribute('aria-atomic', 'false');
      document.body.appendChild(stack);
    }
    return stack;
  }

  function toast(message, variant = 'info', durationMs = 4200) {
    const stack = ensureToastStack();
    const node = document.createElement('div');
    node.className = `toast toast-${variant}`;
    node.setAttribute('role', 'status');
    node.textContent = String(message);
    stack.appendChild(node);

    window.setTimeout(() => {
      const reduced = window.SDMotion && window.SDMotion.prefersReduced();
      if (reduced) {
        node.remove();
        return;
      }
      node.classList.add('is-leaving');
      window.setTimeout(() => node.remove(), 160);
    }, durationMs);
  }

  window.SDApi = {
    ApiError,
    setCsrfToken,
    getCsrfToken,
    request,
    toast,
  };
})();
