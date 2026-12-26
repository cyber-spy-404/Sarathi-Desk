'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadUiWithDomStub() {
  class NodeStub {}
  function makeNode(tag, isText = false) {
    const node = Object.create(NodeStub.prototype);
    let _className = '';
    Object.defineProperty(node, 'className', {
      get() { return _className; },
      set(v) {
        _className = String(v);
        node.classList._set = new Set(_className.split(/\s+/).filter(Boolean));
      },
      enumerable: true,
    });
    return Object.assign(node, {
      tagName: String(tag || '').toUpperCase(),
      nodeType: isText ? 3 : 1,
      attrs: {},
      children: [],
      textContent: '',
      listeners: {},
      classList: {
        _set: new Set(),
        add(c) { this._set.add(c); },
        remove(c) { this._set.delete(c); },
        contains(c) { return this._set.has(c); },
      },
      setAttribute(k, v) {
        this.attrs[k] = String(v);
        if (k === 'class') {
          this.classList._set = new Set(String(v).split(/\s+/).filter(Boolean));
        }
      },
      getAttribute(k) { return this.attrs[k] ?? null; },
      appendChild(child) {
        this.children.push(child);
        if (child && child.nodeType === 3) this.textContent += child.nodeValue;
        return child;
      },
      addEventListener(type, fn) { this.listeners[type] = fn; },
      removeEventListener() {},
      contains() { return false; },
      focus() {},
      querySelectorAll() { return []; },
    });
  }

  const documentStub = {
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
    createTextNode: (text) => {
      const n = makeNode('#text', true);
      n.nodeValue = String(text);
      return n;
    },
    addEventListener() {},
    removeEventListener() {},
    getElementById: () => null,
    activeElement: null,
  };
  const windowStub = { document: documentStub };
  const code = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'ui.js'), 'utf8');
  vm.runInNewContext(code, { window: windowStub, document: documentStub, Node: NodeStub, console, Intl, Date, Object, Array, Set, Map, String, Number, Boolean, RegExp, Math });
  return windowStub.SDUi;
}

function collectText(node) {
  if (!node) return '';
  if (node.nodeType === 3) return node.nodeValue || '';
  return (node.textContent || '') + (node.children || []).map(collectText).join('');
}

test('classifyRemark handles placeholder, semantic status, keyword overrides, and strict tone typing in O(1)', () => {
  const ui = loadUiWithDomStub();
  assert.equal(typeof ui.classifyRemark, 'function', 'SDUi.classifyRemark must be exported');
  assert.equal(typeof ui.renderRemarkBox, 'function', 'SDUi.renderRemarkBox must be exported');

  // Placeholders ("not applicable", "N/A", "none", "—", empty) -> muted tone with isPlaceholder = true
  for (const blank of ['not applicable', 'Not Applicable.', 'N/A', 'na', 'none', 'nil', '-', '—', 'null', '   ']) {
    const meta = ui.classifyRemark(blank, 'COMPLETED');
    assert.equal(meta.tone, 'muted', `Expected muted tone for "${blank}"`);
    assert.equal(meta.isPlaceholder, true, `Expected isPlaceholder=true for "${blank}"`);
  }

  // Danger overrides and rejected status
  assert.equal(ui.classifyRemark('Incorrect SMS password entered', 'PENDING').tone, 'danger');
  assert.equal(ui.classifyRemark('Application rejected by RTO', 'REJECTED').tone, 'danger');
  assert.equal(ui.classifyRemark('Some custom reason', 'FAILED').tone, 'danger');
  assert.equal(ui.classifyRemark('Order already exists', 'PENDING').tone, 'danger');

  // Refunded status / keywords -> info
  assert.equal(ui.classifyRemark('Amount refunded to wallet', 'REFUNDED').tone, 'info');
  assert.equal(ui.classifyRemark('₹100.00 credited back', 'COMPLETED').tone, 'info');

  // Warning / waiting keywords
  assert.equal(ui.classifyRemark('Waiting for manual upload', 'PENDING').tone, 'warning');
  assert.equal(ui.classifyRemark('Please verify OTP shortly', 'PROCESSING').tone, 'warning');

  // Success status / keywords
  assert.equal(ui.classifyRemark('Exam passed and screenshot uploaded', 'COMPLETED').tone, 'success');
  assert.equal(ui.classifyRemark('Challan cleared successfully', 'SUCCESS').tone, 'success');

  // Default fallback preserves neutral info tone for unrecognized non-placeholder text
  assert.equal(ui.classifyRemark('Custom operator note #42', null).tone, 'info');
  assert.equal(ui.classifyRemark('Custom operator note #42', null).isPlaceholder, false);
});

test('renderRemarkBox builds safe highlighted DOM with label, tone class, status tag, and zero HTML injection', () => {
  const ui = loadUiWithDomStub();
  const xss = '<img src=x onerror=alert(1)> Invalid password';
  const box = ui.renderRemarkBox(xss, { label: 'Remark', status: 'REJECTED' });
  assert.ok(box.classList.contains('remark-box'));
  assert.ok(box.classList.contains('is-danger'));
  assert.equal(box.getAttribute('role'), 'note');
  const fullText = collectText(box);
  assert.ok(fullText.includes('Remark'));
  assert.ok(fullText.includes(xss), 'Raw text must be preserved verbatim via textContent');

  // Ensure no <img> element was created from XSS payload
  const hasImg = (n) => n.tagName === 'IMG' || (n.children || []).some(hasImg);
  assert.equal(hasImg(box), false, 'renderRemarkBox must never parse HTML');

  // Placeholder "not applicable" keeps clean muted highlight and original text
  const naBox = ui.renderRemarkBox('not applicable', { label: 'Remark', status: 'COMPLETED' });
  assert.ok(naBox.classList.contains('remark-box'));
  assert.ok(naBox.classList.contains('is-muted'));
  assert.ok(collectText(naBox).includes('not applicable'));
  assert.ok(collectText(naBox).includes('Not Provided'));
});
