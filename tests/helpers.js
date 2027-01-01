'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createConfig } = require('../src/config');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/app');

function createCookieJar() {
  const cookies = new Map();

  function store(setCookieHeaders) {
    if (!setCookieHeaders) return;
    const list = Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders];
    for (const raw of list) {
      const semi = raw.indexOf(';');
      const pair = semi >= 0 ? raw.slice(0, semi) : raw;
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const val = pair.slice(eq + 1).trim();
      if (/max-age=0/i.test(raw) || val === '') {
        cookies.delete(name);
      } else {
        cookies.set(name, val);
      }
    }
  }

  function header() {
    if (cookies.size === 0) return '';
    return Array.from(cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  return { store, header, cookies };
}

async function createTestServer(configOverrides = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sarathidesk-test-'));
  const config = createConfig({
    NODE_ENV: 'test',
    DATA_DIR: tmpDir,
    DB_PATH: path.join(tmpDir, 'test.db'),
    PRIMEAPI_MODE: 'mock',
    PRIMEAPI_API_KEY: '',
    CODENAXUS_MODE: 'mock',
    CODENAXUS_API_KEY: '',
    SMTP_HOST: '',
    SMTP_PORT: '587',
    SMTP_SECURE: '0',
    SMTP_REQUIRE_TLS: '0',
    SMTP_USER: '',
    SMTP_PASS: '',
    SMTP_FROM: '',
    TELEGRAM_BOT_TOKEN: '',
    TELEGRAM_ADMIN_CHAT_IDS: '',
    ADMIN_EMAIL: 'admin@test.local',
    ADMIN_PHONE: '9876500000',
    ADMIN_PASSWORD: 'StrongAdminPassword!123',
    APP_SECRET: 'a'.repeat(64),
    QR_SIGNING_SECRET: 'b'.repeat(64),
    DATA_ENCRYPTION_KEY: 'c'.repeat(64),
    MANUAL_STATUS_COOLDOWN_MS: 120000,
    DISABLE_BACKGROUND_POLL: '1',
    ...configOverrides,
  });

  const { db } = openDatabase(config);
  const { app, primeApi, orderService, qrLogin, catalogSync } = createApp(config, db);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  function client() {
    const jar = createCookieJar();
    let csrfToken = null;

    async function req(urlPath, { method = 'GET', body = undefined, headers = {}, skipCsrf = false } = {}) {
      const h = { Accept: 'application/json', ...headers };
      const cookieStr = jar.header();
      if (cookieStr) h.Cookie = cookieStr;
      if (body !== undefined) h['Content-Type'] = 'application/json';
      if (!skipCsrf && csrfToken && method !== 'GET' && method !== 'HEAD') {
        h['X-CSRF-Token'] = csrfToken;
      }
      const res = await fetch(`${baseUrl}${urlPath}`, {
        method,
        headers: h,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      jar.store(res.headers.getSetCookie ? res.headers.getSetCookie() : res.headers.get('set-cookie'));
      const contentType = res.headers.get('content-type') || '';
      let data = null;
      let rawBuffer = null;
      if (contentType.includes('application/json')) {
        data = await res.json();
        if (data?.data?.csrf_token) csrfToken = data.data.csrf_token;
      } else {
        rawBuffer = Buffer.from(await res.arrayBuffer());
      }
      return { status: res.status, headers: res.headers, data, rawBuffer };
    }

    return {
      req,
      jar,
      setCsrf: (t) => {
        csrfToken = t;
      },
      getCsrf: () => csrfToken,
    };
  }

  async function close() {
    await new Promise((resolve) => server.close(resolve));
    try {
      db.close();
    } catch {
      // Ignore.
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup race on Windows.
    }
  }

  return { baseUrl, db, config, primeApi, orderService, qrLogin, catalogSync, client, close };
}

function makeFakeValidJpegBuffer(size = 2400) {
  const buf = Buffer.alloc(size, 0xaa);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  buf[3] = 0xe0;
  return buf;
}

module.exports = { createTestServer, makeFakeValidJpegBuffer };
