'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createTestServer } = require('./helpers');

function startMockSmtpServer() {
  const messages = [];
  const server = net.createServer((socket) => {
    socket.write('220 mock.smtp.local ESMTP Ready\r\n');
    let buffer = '';
    let inData = false;
    let currentData = '';
    let mailFrom = '';
    const rcptTo = [];

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      while (true) {
        if (inData) {
          const endIdx = buffer.indexOf('\r\n.\r\n');
          if (endIdx === -1) break;
          currentData += buffer.slice(0, endIdx);
          buffer = buffer.slice(endIdx + 5);
          inData = false;
          messages.push({ mailFrom, rcptTo: [...rcptTo], raw: currentData });
          currentData = '';
          rcptTo.length = 0;
          socket.write('250 2.0.0 OK queued\r\n');
          continue;
        }
        const nl = buffer.indexOf('\r\n');
        if (nl === -1) break;
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 2);
        const upper = line.toUpperCase();

        if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
          socket.write('250-mock.smtp.local\r\n250 OK\r\n');
        } else if (upper.startsWith('MAIL FROM:')) {
          mailFrom = line.slice(10).trim();
          socket.write('250 OK\r\n');
        } else if (upper.startsWith('RCPT TO:')) {
          rcptTo.push(line.slice(8).trim());
          socket.write('250 OK\r\n');
        } else if (upper === 'DATA') {
          inData = true;
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
        } else if (upper === 'QUIT') {
          socket.write('221 Bye\r\n');
          socket.end();
        } else {
          socket.write('250 OK\r\n');
        }
      }
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        messages,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

test('No stale switchTab() calls remain in public/js/app.js', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  assert.equal(/\bswitchTab\s*\(/.test(src), false, 'Found undefined switchTab() call in public/js/app.js');
  assert.equal(/Download Screenshot/.test(src), true, 'Expected direct Download Screenshot button in My Orders');
});

test('Forgot-password sends real SMTP email with single-use reset link and enforces strict 429 rate limiting', async () => {
  const smtp = await startMockSmtpServer();
  const srv = await createTestServer({
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(smtp.port),
    SMTP_SECURE: '0',
    SMTP_REQUIRE_TLS: '0',
    SMTP_FROM: 'noreply@sarathidesk.local',
    ENABLE_RATE_LIMIT_IN_TEST: '1',
    RATE_LIMIT_GLOBAL_MAX: '50',
    RATE_LIMIT_AUTH_MAX: '50',
    RATE_LIMIT_FORGOT_MAX: '2',
  });

  try {
    const user = srv.client();
    const reg = await user.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Mail User', email: 'mailuser@test.local', phone: '9871100001', password: 'Password123!' },
    });
    assert.equal(reg.status, 201);

    // 1st forgot-password request returns generic success AND sends SMTP mail asynchronously
    const f1 = await user.req('/api/auth/forgot-password', {
      method: 'POST',
      body: { identifier: 'mailuser@test.local' },
    });
    assert.equal(f1.status, 200);
    // Allow async SMTP delivery to complete
    for (let i = 0; i < 30 && smtp.messages.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(smtp.messages.length, 1, 'Expected SMTP email to be sent');
    assert.match(smtp.messages[0].raw, /reset-password\.html\?token=/);
    assert.equal(smtp.messages[0].rcptTo[0], '<mailuser@test.local>');

    // 2nd request allowed (same generic message for unknown email -> non-enumerating)
    const f2 = await user.req('/api/auth/forgot-password', {
      method: 'POST',
      body: { identifier: 'nobody@test.local' },
    });
    assert.equal(f2.status, 200);
    assert.equal(f2.data.data.message, f1.data.data.message);

    // 3rd request blocked by strict forgot-password rate limiter (HTTP 429 + Retry-After)
    const f3 = await user.req('/api/auth/forgot-password', {
      method: 'POST',
      body: { identifier: 'mailuser@test.local' },
    });
    assert.equal(f3.status, 429);
    assert.ok(Number(f3.headers.get('retry-after')) >= 1);
  } finally {
    await srv.close();
    await smtp.close();
  }
});

test('PROCESSING status updates cleanly and COMPLETED eagerly saves proof screenshot on disk (downloadable even after upstream expires 410)', async () => {
  const srv = await createTestServer();
  try {
    const user = srv.client();
    const admin = srv.client();
    await user.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Proof User', email: 'proof@test.local', phone: '9871100002', password: 'Password123!' },
    });
    const uid = (await user.req('/api/auth/me')).data.data.user.id;
    await admin.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });
    await admin.req(`/api/admin/users/${uid}/wallet-adjust`, {
      method: 'POST',
      body: { type: 'credit', amount: 500, note: 'Proof fund' },
    });

    const created = await user.req('/api/orders', {
      method: 'POST',
      body: { application_id: '7111222233', dob: '15/08/1998', password: 'AB12CD', state: 'Uttar Pradesh' },
    });
    assert.equal(created.status, 201);
    const oid = created.data.data.order.id;

    // Transition PENDING -> PROCESSING
    const proc = await admin.req(`/api/admin/orders/${oid}/simulate-status`, {
      method: 'POST',
      body: { status: 'PROCESSING', remark: 'Exam in progress' },
    });
    assert.equal(proc.status, 200);
    assert.equal(proc.data.data.order.order_status, 'PROCESSING');
    const summaryProc = await user.req('/api/orders/summary');
    assert.equal(summaryProc.data.data.processing, 1);

    // Transition PROCESSING -> COMPLETED: screenshot MUST be eagerly saved on disk!
    const done = await admin.req(`/api/admin/orders/${oid}/simulate-status`, {
      method: 'POST',
      body: { status: 'COMPLETED' },
    });
    assert.equal(done.status, 200);
    assert.equal(done.data.data.order.order_status, 'COMPLETED');
    const row = srv.db.prepare('SELECT screenshot_path, screenshot_available FROM orders WHERE id = ?').get(oid);
    assert.equal(row.screenshot_available, 1);
    assert.ok(row.screenshot_path, 'Expected screenshot_path to be saved automatically upon COMPLETED');
    assert.equal(fs.existsSync(path.join(srv.config.screenshotsDir, row.screenshot_path)), true);

    // Even if upstream later expires (410), user can STILL download the saved screenshot!
    srv.primeApi.getLlExamPassScreenshot = async () => ({
      ok: false,
      httpStatus: 410,
      code: 410,
      message: 'Expired upstream',
    });
    const dl = await user.req(`/api/orders/${oid}/screenshot?download=1`);
    assert.equal(dl.status, 200);
    assert.equal(dl.headers.get('content-type'), 'image/png');
    assert.match(dl.headers.get('content-disposition'), /^attachment;/i);
    assert.equal(dl.rawBuffer[0], 0x89);
    assert.equal(dl.rawBuffer[1], 0x50);
  } finally {
    await srv.close();
  }
});
