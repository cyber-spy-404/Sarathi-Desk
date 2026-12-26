'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const net = require('node:net');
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

async function waitForMessages(messages, count, timeoutMs = 3000) {
  const start = Date.now();
  while (messages.length < count && Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 30));
  }
}

test('Payment approval email notifies mdaswifrezasarkar@gmail.com with /admin link on wallet UTR submit and webhook review hold', async () => {
  const smtp = await startMockSmtpServer();
  const webhookSecret = 'whsec_test_approval_email_1234567890';
  const srv = await createTestServer({
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(smtp.port),
    SMTP_SECURE: '0',
    SMTP_REQUIRE_TLS: '0',
    SMTP_FROM: 'SarathiDesk <mdaswifrezasarkar@gmail.com>',
    PAYMENT_APPROVAL_EMAIL: 'mdaswifrezasarkar@gmail.com',
    PAYFLOW_WEBHOOK_SECRET: webhookSecret,
  });

  try {
    const client = srv.client();
    const reg = await client.req('/api/auth/register', {
      method: 'POST',
      body: {
        name: 'Alice <script>alert(1)</script>',
        email: 'alice-pay@example.com',
        phone: '9876543211',
        password: 'StrongPassword!123',
      },
    });
    assert.equal(reg.status, 201);
    assert.equal(srv.config.paymentApprovalEmail, 'mdaswifrezasarkar@gmail.com');

    // 1. Create wallet top-up -> sends Add Money Request email immediately via SMTP.
    const topup1 = await client.req('/api/wallet/topups', { method: 'POST', body: { amount: 500 } });
    assert.equal(topup1.status, 201);
    await waitForMessages(smtp.messages, 1);
    assert.equal(smtp.messages.length, 1, 'Expected Add Money Request email on top-up creation');
    const reqMsg = smtp.messages[0];
    assert.deepEqual(reqMsg.rcptTo, ['<mdaswifrezasarkar@gmail.com>']);
    assert.match(reqMsg.raw, /Wallet Top-Up Request/i);
    assert.match(reqMsg.raw, new RegExp(topup1.data.data.topup.topup_code));
    assert.match(reqMsg.raw, /500\.00/);
    assert.match(reqMsg.raw, /\/admin/);
    const reqHtml = reqMsg.raw.split('Content-Type: text/html')[1] || '';
    assert.match(reqHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.equal(reqHtml.includes('<script>alert(1)</script>'), false);

    // 2. Submit UTR -> must email mdaswifrezasarkar@gmail.com with UTR and /admin link.
    const utr1 = '412345678901';
    const sub1 = await client.req(`/api/wallet/topups/${topup1.data.data.topup.id}/utr`, {
      method: 'POST',
      body: { utr: utr1 },
    });
    assert.equal(sub1.status, 200);

    await waitForMessages(smtp.messages, 2);
    assert.equal(smtp.messages.length, 2, 'Expected payment approval email on UTR submit');
    const msg1 = smtp.messages[1];
    assert.deepEqual(msg1.rcptTo, ['<mdaswifrezasarkar@gmail.com>']);
    assert.match(msg1.raw, new RegExp(topup1.data.data.topup.topup_code));
    assert.match(msg1.raw, /500\.00/);
    assert.match(msg1.raw, new RegExp(utr1));
    assert.match(msg1.raw, /\/admin/);
    const htmlPart1 = msg1.raw.split('Content-Type: text/html')[1] || '';
    assert.match(htmlPart1, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.equal(htmlPart1.includes('<script>alert(1)</script>'), false);

    // 3. Create 2nd top-up (sends request email #3), then duplicate UTR submission (409) must NOT send an extra email.
    const topup2 = await client.req('/api/wallet/topups', { method: 'POST', body: { amount: 600 } });
    assert.equal(topup2.status, 201);
    await waitForMessages(smtp.messages, 3);
    assert.equal(smtp.messages.length, 3, 'Expected Add Money Request email for 2nd top-up');
    const subDup = await client.req(`/api/wallet/topups/${topup2.data.data.topup.id}/utr`, {
      method: 'POST',
      body: { utr: utr1 },
    });
    assert.equal(subDup.status, 409);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(smtp.messages.length, 3, 'Duplicate UTR rejection must not emit approval email');

    // 4. PayFlow webhook duplicate UTR hold (409 manual review) must notify admin email (#4).
    srv.db
      .prepare('UPDATE wallet_topups SET gateway_order_no = ?, gateway_provider = ? WHERE id = ?')
      .run('PF_DUP_1001', 'payflow', topup2.data.data.topup.id);

    const payload = JSON.stringify({
      event: 'order.paid',
      order: {
        order_no: 'PF_DUP_1001',
        amount: 600,
        currency: 'INR',
        status: 'paid',
        utr: utr1,
      },
    });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = crypto.createHmac('sha256', webhookSecret).update(payload).digest('hex');
    const whRes = await fetch(`${srv.baseUrl}/api/webhooks/payflow`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Signature': sig,
        'X-Webhook-Timestamp': ts,
      },
      body: payload,
    });
    assert.equal(whRes.status, 409);

    await waitForMessages(smtp.messages, 4);
    assert.equal(smtp.messages.length, 4, 'Expected 4th email for PayFlow duplicate-UTR review hold');
    const msg2 = smtp.messages[3];
    assert.deepEqual(msg2.rcptTo, ['<mdaswifrezasarkar@gmail.com>']);
    assert.match(msg2.raw, new RegExp(topup2.data.data.topup.topup_code));
    assert.match(msg2.raw, /600\.00/);
    assert.match(msg2.raw, /manual review|Duplicate UTR/i);
    assert.match(msg2.raw, /\/admin/);

    // 5. Admin approves top-up #1 -> sends "Approved & Credited" email FROM mdaswifrezasarkar@gmail.com TO user's email.
    const admin = srv.client();
    const admLogin = await admin.req('/api/admin-auth/login', {
      method: 'POST',
      body: { identifier: srv.config.adminEmail, password: srv.config.adminPassword },
    });
    assert.equal(admLogin.status, 200);
    const approveRes = await admin.req(`/api/admin/wallet-topups/${topup1.data.data.topup.id}/approve`, { method: 'POST' });
    assert.equal(approveRes.status, 200);

    await waitForMessages(smtp.messages, 5);
    assert.equal(smtp.messages.length, 5, 'Expected approval email to user when wallet top-up is approved');
    const approvedMsg = smtp.messages[4];
    assert.deepEqual(approvedMsg.rcptTo, ['<alice-pay@example.com>']);
    assert.match(approvedMsg.raw, /^From:\s*SarathiDesk <mdaswifrezasarkar@gmail\.com>/m);
    assert.match(approvedMsg.raw, /Approved & Credited/i);
    assert.match(approvedMsg.raw, /500\.00/);
    assert.match(approvedMsg.raw, /\?tab=wallet/);
    assert.match(approvedMsg.raw, /#047857/);

    // 6. Submit valid UTR on top-up #2 (#6 admin alert), then admin rejects it -> sends "Payment Rejected" email (#7) TO user's email.
    const sub2 = await client.req(`/api/wallet/topups/${topup2.data.data.topup.id}/utr`, {
      method: 'POST',
      body: { utr: '512345678902' },
    });
    assert.equal(sub2.status, 200);
    await waitForMessages(smtp.messages, 6);
    const rejRes = await admin.req(`/api/admin/wallet-topups/${topup2.data.data.topup.id}/reject`, {
      method: 'POST',
      body: { reason: 'UTR not found in bank statement.' },
    });
    assert.equal(rejRes.status, 200);
    await waitForMessages(smtp.messages, 7);
    assert.equal(smtp.messages.length, 7, 'Expected rejection email to user when wallet top-up is rejected');
    const rejectedMsg = smtp.messages[6];
    assert.deepEqual(rejectedMsg.rcptTo, ['<alice-pay@example.com>']);
    assert.match(rejectedMsg.raw, /^From:\s*SarathiDesk <mdaswifrezasarkar@gmail\.com>/m);
    assert.match(rejectedMsg.raw, /Payment Rejected/i);
    assert.match(rejectedMsg.raw, /UTR not found in bank statement\./);
  } finally {
    await srv.close();
    await smtp.close();
  }
});
