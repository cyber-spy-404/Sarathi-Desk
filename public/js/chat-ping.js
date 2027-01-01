/* GPU-Accelerated Floating Support Chat Ping Widget (CSP-safe, zero innerHTML) */
(function () {
  if (document.getElementById('chatPingRoot')) return;

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const REDUCED_MOTION =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const MAX_MESSAGES = 20;
  const TYPING_DELAY_MS = REDUCED_MOTION ? 0 : 620;

  let isOpen = false;
  let unreadCount = 0;
  let typingTimer = null;
  let navObserver = null;
  let pingCount = 0;

  const SAMPLE_PINGS = [
    'Support desk is online — ask about LL Exam, Challan, or Wallet.',
    'Tip: You can check Challan or Insurance without logging in.',
    'Need fast help? Tap WhatsApp or Telegram below.',
  ];

  function makeEl(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'text') node.textContent = String(v);
      else if (k === 'class') node.className = String(v);
      else if (k === 'onClick' && typeof v === 'function') node.addEventListener('click', v);
      else if (v === true) node.setAttribute(k, '');
      else node.setAttribute(k, String(v));
    }
    for (const c of children) {
      if (c === null || c === undefined || c === false) continue;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return node;
  }

  function makeSvg(paths, size = 22, strokeWidth = 2) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', String(strokeWidth));
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of paths) {
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
    return svg;
  }

  function formatTimeNow() {
    try {
      return new Date().toLocaleTimeString('en-IN', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
        timeZone: 'Asia/Kolkata',
      });
    } catch {
      return 'Just now';
    }
  }

  const root = makeEl('div', { id: 'chatPingRoot', class: 'chat-ping-root' });

  const messagesEl = makeEl('div', {
    id: 'chatPingMessages',
    class: 'chat-ping-messages',
    role: 'log',
    'aria-live': 'polite',
    'aria-relevant': 'additions',
  });

  function appendBubble(text, { isIncoming = true, animate = true } = {}) {
    const safeText = String(text || 'New message').trim().slice(0, 240);
    const bubble = makeEl(
      'div',
      { class: `chat-ping-bubble${isIncoming ? '' : ' is-note'}${animate ? ' is-entering' : ''}` },
      makeEl('span', { class: 'chat-ping-bubble-text', text: safeText }),
      makeEl('span', { class: 'chat-ping-bubble-time tabular', text: formatTimeNow() })
    );
    messagesEl.appendChild(bubble);
    while (messagesEl.children.length > MAX_MESSAGES) {
      messagesEl.removeChild(messagesEl.firstChild);
    }
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  appendBubble('Hi! Need help with an order, challan, insurance, or wallet? Reach us directly below.', {
    isIncoming: true,
    animate: false,
  });

  const badgeEl = makeEl('span', {
    id: 'chatPingBadge',
    class: 'chat-ping-badge tabular',
    hidden: true,
    'aria-label': 'Unread notifications',
  });

  const launcherIconChat = makeSvg(
    ['M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z'],
    22,
    2
  );
  const launcherIconClose = makeSvg(['M18 6L6 18', 'M6 6l12 12'], 20, 2.2);
  launcherIconClose.classList.add('chat-ping-icon-close');
  launcherIconChat.classList.add('chat-ping-icon-chat');

  const launcherBtn = makeEl(
    'button',
    {
      id: 'chatPingLauncher',
      type: 'button',
      class: 'chat-ping-launcher',
      'aria-label': 'Open Amar Sarathi support chat',
      'aria-expanded': 'false',
      'aria-controls': 'chatPingPanel',
      onClick: () => togglePanel(!isOpen),
    },
    launcherIconChat,
    launcherIconClose,
    badgeEl
  );

  const panelCloseBtn = makeEl(
    'button',
    {
      type: 'button',
      class: 'chat-ping-close',
      'aria-label': 'Close support chat',
      onClick: () => togglePanel(false, { restoreFocus: true }),
    },
    makeSvg(['M18 6L6 18', 'M6 6l12 12'], 16, 2.2)
  );

  const simulateBtn = makeEl('button', {
    id: 'chatPingSimulateBtn',
    type: 'button',
    class: 'chat-ping-sim-btn',
    text: 'Simulate Ping',
    onClick: () => {
      const msg = SAMPLE_PINGS[pingCount % SAMPLE_PINGS.length];
      pingCount += 1;
      window.triggerChatPing(msg);
    },
  });

  const panelEl = makeEl(
    'section',
    {
      id: 'chatPingPanel',
      class: 'chat-ping-panel',
      role: 'dialog',
      'aria-modal': 'false',
      'aria-label': 'Amar Sarathi Support Chat',
      hidden: true,
    },
    makeEl(
      'header',
      { class: 'chat-ping-head' },
      makeEl(
        'div',
        { class: 'chat-ping-head-info' },
        makeEl('span', { class: 'chat-ping-status-dot', 'aria-hidden': 'true' }),
        makeEl(
          'div',
          { class: 'chat-ping-head-copy' },
          makeEl('span', { class: 'chat-ping-title', text: 'Amar Sarathi Support' }),
          makeEl('span', { class: 'chat-ping-subtitle', text: 'Online · replies fast on WhatsApp & Telegram' })
        )
      ),
      panelCloseBtn
    ),
    messagesEl,
    makeEl(
      'div',
      { class: 'chat-ping-links' },
      makeEl(
        'a',
        {
          class: 'chat-ping-link is-wa',
          href: '/support/whatsapp',
          target: '_blank',
          rel: 'noopener noreferrer',
        },
        makeSvg(
          ['M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z'],
          15,
          2
        ),
        makeEl('span', { text: 'WhatsApp' })
      ),
      makeEl(
        'a',
        {
          class: 'chat-ping-link is-tg',
          href: 'https://t.me/+GBlQorx08iZiYWJl',
          target: '_blank',
          rel: 'noopener noreferrer',
        },
        makeSvg(['M22 2L11 13', 'M22 2l-7 20-4-9-9-4 20-7z'], 15, 2),
        makeEl('span', { text: 'TG Group' })
      ),
      makeEl(
        'a',
        {
          class: 'chat-ping-link is-tg',
          href: 'https://t.me/amarsarathiud',
          target: '_blank',
          rel: 'noopener noreferrer',
        },
        makeSvg(['M22 2L11 13', 'M22 2l-7 20-4-9-9-4 20-7z'], 15, 2),
        makeEl('span', { text: 'TG Direct' })
      )
    ),
    makeEl(
      'footer',
      { class: 'chat-ping-foot' },
      makeEl('span', { class: 'chat-ping-foot-note', text: '24×7 Support Desk' }),
      simulateBtn
    )
  );

  root.appendChild(panelEl);
  root.appendChild(launcherBtn);

  function clearBadge() {
    unreadCount = 0;
    badgeEl.hidden = true;
    badgeEl.textContent = '';
    badgeEl.classList.remove('is-popping');
  }

  function incrementBadge() {
    unreadCount += 1;
    badgeEl.textContent = unreadCount > 99 ? '99+' : String(unreadCount);
    badgeEl.hidden = false;
    badgeEl.classList.remove('is-popping');
    // Force reflow so rapid consecutive pings retrigger the pop transform cleanly.
    void badgeEl.offsetWidth;
    badgeEl.classList.add('is-popping');
  }

  function showTypingIndicator() {
    let typingEl = document.getElementById('chatPingTyping');
    if (typingEl) return typingEl;
    typingEl = makeEl(
      'div',
      { id: 'chatPingTyping', class: 'chat-ping-typing', 'aria-label': 'Support is typing' },
      makeEl('span', { class: 'chat-ping-dot' }),
      makeEl('span', { class: 'chat-ping-dot' }),
      makeEl('span', { class: 'chat-ping-dot' })
    );
    messagesEl.appendChild(typingEl);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return typingEl;
  }

  function removeTypingIndicator() {
    const typingEl = document.getElementById('chatPingTyping');
    if (typingEl) typingEl.remove();
  }

  function togglePanel(nextOpen, { restoreFocus = false } = {}) {
    isOpen = Boolean(nextOpen);
    root.classList.toggle('is-open', isOpen);
    panelEl.hidden = !isOpen;
    launcherBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    launcherBtn.setAttribute('aria-label', isOpen ? 'Close support chat' : 'Open Amar Sarathi support chat');
    if (isOpen) {
      clearBadge();
      messagesEl.scrollTop = messagesEl.scrollHeight;
    } else if (restoreFocus) {
      launcherBtn.focus({ preventScroll: true });
    }
  }

  function triggerChatPing(message = 'New message') {
    const cleanMsg = String(message || 'New message').trim().slice(0, 240);
    if (!isOpen) incrementBadge();

    if (typingTimer) {
      clearTimeout(typingTimer);
      typingTimer = null;
      removeTypingIndicator();
    }

    if (TYPING_DELAY_MS === 0) {
      appendBubble(cleanMsg, { isIncoming: true, animate: true });
      return unreadCount;
    }

    showTypingIndicator();
    typingTimer = setTimeout(() => {
      typingTimer = null;
      removeTypingIndicator();
      appendBubble(cleanMsg, { isIncoming: true, animate: true });
    }, TYPING_DELAY_MS);
    return unreadCount;
  }

  function syncBottomNavOffset() {
    const bnav = document.getElementById('mobileBottomNav');
    root.classList.toggle('has-bottom-nav', Boolean(bnav && !bnav.hidden));
  }

  function mount() {
    document.body.appendChild(root);
    syncBottomNavOffset();
    const bnav = document.getElementById('mobileBottomNav');
    if (bnav && typeof MutationObserver === 'function') {
      navObserver = new MutationObserver(syncBottomNavOffset);
      navObserver.observe(bnav, { attributes: true, attributeFilter: ['hidden'] });
    }
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && isOpen) {
        togglePanel(false, { restoreFocus: true });
      }
    });
  }

  window.triggerChatPing = triggerChatPing;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount);
  } else {
    mount();
  }
})();
