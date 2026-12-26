'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { createTestServer } = require('./helpers');
const { createConfig } = require('../src/config');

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
        close: () => new Promise((res) => server.close(res)),
      });
    });
  });
}

async function waitForCount(messages, expected, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (messages.length < expected && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 30));
  }
}

test('Admin responses send customer SMTP emails (challan quote, manual complete, manual reject, LL exam manual actions) with HTML escaping', async () => {
  const smtp = await startMockSmtpServer();
  const srv = await createTestServer({
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(smtp.port),
    SMTP_SECURE: '0',
    SMTP_REQUIRE_TLS: '0',
    SMTP_FROM: 'noreply@sarathidesk.local',
  });

  try {
    const user = srv.client();
    const admin = srv.client();

    await user.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Customer One', email: 'cust1@test.local', phone: '9876541234', password: 'Password123!' },
    });
    await admin.req('/api/admin-auth/login', {
      method: 'POST',
      body: { identifier: srv.config.adminEmail, password: srv.config.adminPassword },
    });

    const userId = srv.db.prepare("SELECT id FROM users WHERE email = 'cust1@test.local'").get().id;
    await admin.req(`/api/admin/users/${userId}/wallet-adjust`, {
      method: 'POST',
      body: { type: 'credit', amount: 1500, note: 'Seed wallet' },
    });

    const findCustMsg = (pattern) =>
      smtp.messages.find((m) => m.rcptTo.some((r) => r.includes('cust1@test.local')) && pattern.test(m.raw));
    const waitForCustMatch = async (pattern, timeoutMs = 3000) => {
      const deadline = Date.now() + timeoutMs;
      while (!findCustMsg(pattern) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      return findCustMsg(pattern);
    };

    // 1. Challan quote sends email with amount, state, escaped note, and service link.
    const ch1 = await user.req('/api/services/traffic-rto-challan/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234', mobile_number: '9876541234', states: ['Delhi'] } },
    });
    const order1 = ch1.data.data.order;
    const qRes = await admin.req(`/api/admin/service-orders/${order1.id}/challan-quote`, {
      method: 'POST',
      body: { amount: 500, state: 'Delhi', message: 'Overspeed <script>alert(1)</script>' },
    });
    assert.equal(qRes.status, 200);
    const m1 = await waitForCustMatch(/Action Required/i);
    assert.ok(m1, 'Customer must receive Action Required quote email');
    assert.match(m1.raw, /500\.00/);
    assert.match(m1.raw, /Delhi/);
    assert.match(m1.raw, /\/services\/traffic-rto-challan/);
    const htmlPart1 = m1.raw.split(/Content-Type:\s*text\/html/i)[1] || '';
    assert.ok(!htmlPart1.includes('<script>'), 'HTML email part must escape <script>');
    assert.ok(htmlPart1.includes('&lt;script&gt;'));

    // 2. Customer pays challan (without file yet -> PAID/PENDING), then admin completes it -> email sent.
    assert.equal((await user.req(`/api/services/orders/${order1.id}/pay-challan`, { method: 'POST' })).status, 200);
    const compRes = await admin.req(`/api/admin/service-orders/${order1.id}/complete`, {
      method: 'POST',
      body: { message: 'Challan cleared and receipt uploaded.' },
    });
    assert.equal(compRes.status, 200);
    const m2 = await waitForCustMatch(/Challan cleared and receipt uploaded\./);
    assert.ok(m2, 'Customer must receive completion email');
    assert.match(m2.raw, /Completed/i);

    // 3. Admin rejects another unpaid challan -> email sent without refund amount.
    const ch2 = await user.req('/api/services/traffic-rto-challan/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'MH12XY9999', mobile_number: '9876541234', states: ['Maharashtra'] } },
    });
    const rejRes = await admin.req(`/api/admin/service-orders/${ch2.data.data.order.id}/reject`, {
      method: 'POST',
      body: { reason: 'No pending challan found' },
    });
    assert.equal(rejRes.status, 200);
    const m3 = await waitForCustMatch(/No pending challan found/);
    assert.ok(m3, 'Customer must receive rejection email');
    assert.match(m3.raw, /Rejected/i);
    assert.ok(!m3.raw.includes('Refunded to Wallet'));

    // 4. Switch LL Exam to manual mode, submit order, then manual-complete -> email sent.
    await admin.req('/api/admin/services/ll-exam-pass', {
      method: 'PATCH',
      body: { is_enabled: true, fulfillment_mode: 'manual', retail_price_inr: 100 },
    });
    const ll1 = await user.req('/api/orders', {
      method: 'POST',
      body: {
        application_id: '5771733701',
        dob: '15/09/1999',
        password: 'AB12CD',
        state: 'Delhi',
      },
    });
    assert.equal(ll1.status, 201);
    const llComp = await admin.req(`/api/admin/orders/${ll1.data.data.order.id}/manual-complete`, {
      method: 'POST',
      body: { message: 'LL exam passed manually.' },
    });
    assert.equal(llComp.status, 200);
    const m4 = await waitForCustMatch(/LL exam passed manually\./);
    assert.ok(m4, 'Customer must receive manual LL completion email');
    assert.match(m4.raw, /LL Exam Pass/);
    assert.match(m4.raw, /\?tab=orders/);

    // 5. Submit second LL Exam order, manual-reject -> email sent with refund notice.
    const ll2 = await user.req('/api/orders', {
      method: 'POST',
      body: {
        application_id: '5771733702',
        dob: '15/09/1999',
        password: 'EF34GH',
        state: 'Delhi',
      },
    });
    assert.equal(ll2.status, 201);
    const llRej = await admin.req(`/api/admin/orders/${ll2.data.data.order.id}/manual-reject`, {
      method: 'POST',
      body: { reason: 'Incorrect SMS password' },
    });
    assert.equal(llRej.status, 200);
    const m5 = await waitForCustMatch(/Incorrect SMS password/);
    assert.ok(m5, 'Customer must receive manual LL rejection + refund email');
    assert.match(m5.raw, /Rejected & Refunded/i);
    assert.match(m5.raw, /100\.00/);
  } finally {
    await srv.close();
    await smtp.close();
  }
});

test('Gmail SMTP config strips spaces from 16-char App Password and defaults From to SMTP_USER', () => {
  const gmailCfg = createConfig({
    NODE_ENV: 'development',
    SMTP_HOST: 'smtp.gmail.com',
    SMTP_PORT: '587',
    SMTP_USER: 'sender@gmail.com',
    SMTP_PASS: 'abcd efgh ijkl mnop',
    SMTP_FROM: '',
  });
  assert.equal(gmailCfg.smtp.host, 'smtp.gmail.com');
  assert.equal(gmailCfg.smtp.port, 587);
  assert.equal(gmailCfg.smtp.requireTls, true);
  assert.equal(gmailCfg.smtp.pass, 'abcdefghijklmnop');
  assert.equal(gmailCfg.smtp.from, 'SarathiDesk <sender@gmail.com>');

  const otherCfg = createConfig({
    NODE_ENV: 'development',
    SMTP_HOST: 'smtp.other.example',
    SMTP_USER: 'user@other.example',
    SMTP_PASS: 'keep space',
    SMTP_FROM: '',
  });
  assert.equal(otherCfg.smtp.pass, 'keep space');
  assert.equal(otherCfg.smtp.from, '');
});
