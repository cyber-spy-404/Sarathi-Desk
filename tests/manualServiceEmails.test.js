'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { createTestServer } = require('./helpers');

function startMockSmtpServer() {
  const messages = [];
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.write('220 mock.smtp.local ESMTP Ready\r\n');
    let buffer = '';
    let inData = false;
    let currentData = '';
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
          messages.push({ rcptTo: [...rcptTo], raw: currentData });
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
        close: () =>
          new Promise((res) => {
            for (const s of sockets) s.destroy();
            server.close(res);
          }),
      });
    });
  });
}

async function waitForCount(messages, expected, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (messages.length < expected && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 25));
  }
}

test('Every manual service sends BOTH admin alert email and customer confirmation email (zero secret leaks)', async () => {
  const smtp = await startMockSmtpServer();
  const srv = await createTestServer({
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(smtp.port),
    SMTP_SECURE: '0',
    SMTP_REQUIRE_TLS: '0',
    SMTP_FROM: 'SarathiDesk <noreply@test.local>',
    PAYMENT_APPROVAL_EMAIL: 'mdaswifrezasarkar@gmail.com',
  });

  try {
    const user = srv.client();
    const admin = srv.client();

    await user.req('/api/auth/register', {
      method: 'POST',
      body: { name: '=SUM(1,1)', email: 'manual@test.local', phone: '9876545555', password: 'Password123!' },
    });
    await admin.req('/api/admin-auth/login', {
      method: 'POST',
      body: { identifier: srv.config.adminEmail, password: srv.config.adminPassword },
    });
    const uid = srv.db.prepare("SELECT id FROM users WHERE email = 'manual@test.local'").get().id;
    await admin.req(`/api/admin/users/${uid}/wallet-adjust`, {
      method: 'POST',
      body: { type: 'credit', amount: 2000, note: 'Seed wallet' },
    });

    // 1. PUC callback request -> 2 emails (admin + customer)
    const puc = await user.req('/api/services/vehicle-puc-request/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01AB1234', mobile_number: '9876545555', fuel_type: 'Petrol', terms_accepted: true } },
    });
    assert.equal(puc.status, 200);
    await waitForCount(smtp.messages, 2);
    assert.equal(smtp.messages.length, 2);
    assert.ok(smtp.messages.some((m) => m.rcptTo.some((r) => r.includes('mdaswifrezasarkar@gmail.com')) && /Manual Request/i.test(m.raw)));
    assert.ok(smtp.messages.some((m) => m.rcptTo.some((r) => r.includes('manual@test.local')) && /Request Received/i.test(m.raw)));

    // 2. Traffic / RTO Challan submit -> 2 more emails (total 4; user no longer selects state)
    const ch = await user.req('/api/services/traffic-rto-challan/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'WB02XY7788', mobile_number: '9876545555' } },
    });
    assert.equal(ch.status, 200);
    await waitForCount(smtp.messages, 4);
    assert.equal(smtp.messages.length, 4);
    assert.ok(smtp.messages.slice(2).some((m) => /Price Proof Needed/i.test(m.raw) && /WB02XY7788/.test(m.raw)));
    assert.ok(smtp.messages.slice(2).some((m) => m.rcptTo.some((r) => r.includes('manual@test.local')) && /Traffic \/ RTO Challan/.test(m.raw)));

    // 3. Admin quotes challan -> 1 customer email (total 5) carrying admin-selected states
    const q = await admin.req(`/api/admin/service-orders/${ch.data.data.order.id}/challan-quote`, {
      method: 'POST',
      body: { amount: 400, service_charge: 50, states: ['West Bengal', 'Delhi'] },
    });
    assert.equal(q.status, 200);
    await waitForCount(smtp.messages, 5);
    assert.equal(smtp.messages.length, 5);
    assert.ok(/West Bengal, Delhi/.test(smtp.messages[4].raw));

    // 4. Customer pays challan -> 2 emails (admin "Upload Final PDF" + customer receipt, total 7)
    const pay = await user.req(`/api/services/orders/${ch.data.data.order.id}/pay-challan`, { method: 'POST' });
    assert.equal(pay.status, 200);
    await waitForCount(smtp.messages, 7);
    assert.equal(smtp.messages.length, 7);
    assert.ok(smtp.messages.slice(5).some((m) => /Upload Final PDF/i.test(m.raw) && /450\.00/.test(m.raw)));
    assert.ok(smtp.messages.slice(5).some((m) => m.rcptTo.some((r) => r.includes('manual@test.local')) && /Paid/.test(m.raw)));

    // 5. Any API service switched to Manual Desk (rc-hd-pdf) -> 2 emails (total 9)
    await admin.req('/api/admin/services/rc-hd-pdf', {
      method: 'PATCH',
      body: { is_enabled: true, fulfillment_mode: 'manual', retail_price_inr: 25 },
    });
    const rc = await user.req('/api/services/rc-hd-pdf/execute', {
      method: 'POST',
      body: { params: { rc_number: 'DL01AB9999' } },
    });
    assert.equal(rc.status, 200);
    await waitForCount(smtp.messages, 9);
    assert.equal(smtp.messages.length, 9);
    assert.ok(smtp.messages.slice(7).some((m) => /New Manual Desk Order/i.test(m.raw)));

    // 6. LL Exam Pass in Manual Mode -> 2 emails (total 11), SMS password NEVER leaked in email OR CSV!
    await admin.req('/api/admin/services/ll-exam-pass', {
      method: 'PATCH',
      body: { is_enabled: true, fulfillment_mode: 'manual', retail_price_inr: 100 },
    });
    const ll = await user.req('/api/orders', {
      method: 'POST',
      body: { application_id: '5771739991', dob: '15/09/1999', password: 'ZX98QP', state: 'Delhi' },
    });
    assert.equal(ll.status, 201);
    await waitForCount(smtp.messages, 11);
    assert.equal(smtp.messages.length, 11);
    const llBatch = smtp.messages.slice(9);
    const llAdminMail = llBatch.find((m) => /New Manual LL Exam Order/i.test(m.raw));
    assert.ok(llAdminMail, 'Admin alert email must be sent for manual LL order');
    assert.ok(/Content-Type:\s*multipart\/mixed/i.test(llAdminMail.raw), 'Admin manual LL email must attach CSV via multipart/mixed');
    assert.ok(/filename="manual-ll-exam-orders\.csv"/i.test(llAdminMail.raw), 'Attachment filename must be manual-ll-exam-orders.csv');
    const csvPartMatch = llAdminMail.raw.match(/filename="manual-ll-exam-orders\.csv"\r\n\r\n([A-Za-z0-9+/=\r\n]+)/);
    assert.ok(csvPartMatch, 'Base64 CSV payload must exist in email');
    const decodedCsv = Buffer.from(csvPartMatch[1].replace(/\r?\n/g, ''), 'base64').toString('utf8');
    assert.ok(decodedCsv.startsWith('\uFEFF'), 'CSV must start with UTF-8 BOM for Excel');
    assert.ok(decodedCsv.includes("'=SUM(1,1)"), 'Formula injection must be neutralized with leading apostrophe');
    assert.ok(decodedCsv.includes('5771739991') && decodedCsv.includes('15/09/1999') && decodedCsv.includes('Delhi'));
    assert.ok(decodedCsv.includes('[Encrypted — view in /admin]'));
    assert.ok(!decodedCsv.includes('ZX98QP'), 'SMS password must NEVER be written to CSV');

    assert.ok(llBatch.some((m) => m.rcptTo.some((r) => r.includes('manual@test.local')) && /LL Exam Pass/.test(m.raw)));
    for (const m of llBatch) {
      assert.ok(!m.raw.includes('ZX98QP'), 'SMS password must NEVER appear in email');
    }

    // 7. Admin-only CSV download route enforces RBAC and headers.
    const userExport = await user.req('/api/admin/exports/manual-ll-orders.csv');
    assert.equal(userExport.status, 403, 'Non-admin must be blocked from downloading CSV export');
    const adminExport = await admin.req('/api/admin/exports/manual-ll-orders.csv');
    assert.equal(adminExport.status, 200);
    assert.match(String(adminExport.headers.get('content-type') || ''), /text\/csv/i);
    assert.equal(adminExport.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(adminExport.headers.get('cache-control'), 'no-store');
    assert.match(String(adminExport.headers.get('content-disposition') || ''), /manual-ll-exam-orders\.csv/);
    const exportedText = adminExport.rawBuffer.toString('utf8');
    assert.equal(exportedText, decodedCsv, 'Downloaded CSV must match emailed attachment exactly');
  } finally {
    await srv.close();
    await smtp.close();
  }
});

test('Multiple notification emails (comma/semicolon-separated) deliver single SMTP message to all valid deduplicated recipients and block CRLF injection', async () => {
  const smtp = await startMockSmtpServer();
  const srv = await createTestServer({
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(smtp.port),
    SMTP_SECURE: '0',
    SMTP_REQUIRE_TLS: '0',
    SMTP_FROM: 'SarathiDesk <noreply@test.local>',
    PAYMENT_APPROVAL_EMAIL: 'mdaswifrezasarkar@gmail.com, second@test.local; second@test.local, invalid-addr, evil@test.local\r\nBcc:x@x.com',
  });
  try {
    assert.deepEqual(srv.config.paymentApprovalEmails, ['mdaswifrezasarkar@gmail.com', 'second@test.local']);
    assert.equal(srv.config.paymentApprovalEmail, 'mdaswifrezasarkar@gmail.com, second@test.local');

    const user = srv.client();
    await user.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Multi Notify', email: 'multi@test.local', phone: '9876546666', password: 'Password123!' },
    });
    const multiUid = srv.db.prepare("SELECT id FROM users WHERE email = 'multi@test.local'").get().id;
    srv.db.prepare('UPDATE users SET wallet_balance_inr = 500 WHERE id = ?').run(multiUid);
    const puc = await user.req('/api/services/vehicle-puc-request/execute', {
      method: 'POST',
      body: { params: { vehicle_number: 'DL01MULTI1', mobile_number: '9876546666', fuel_type: 'Diesel', terms_accepted: true } },
    });
    assert.equal(puc.status, 200);
    await waitForCount(smtp.messages, 2);
    const adminMail = smtp.messages.find((m) => /New Manual Request/i.test(m.raw));
    assert.ok(adminMail, 'Admin multi-recipient alert must be sent');
    assert.equal(adminMail.rcptTo.length, 2, 'Deduplicated valid recipients only');
    assert.ok(adminMail.rcptTo.some((r) => r.includes('mdaswifrezasarkar@gmail.com')));
    assert.ok(adminMail.rcptTo.some((r) => r.includes('second@test.local')));
    assert.ok(!adminMail.raw.includes('evil@test.local'), 'CRLF injection entry must be rejected');
    assert.ok(!adminMail.raw.includes('Bcc:'), 'No injected Bcc header allowed');
  } finally {
    await srv.close();
    await smtp.close();
  }
});
