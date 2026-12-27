'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createTestServer, makeFakeValidJpegBuffer } = require('./helpers');
const { createOrderService } = require('../src/services/orders');

function istStamp(date) {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}

test('Auto-delete purges all settled order records, PII, files, audit logs & CSV rows older than 7 days while preserving wallet ledger and active orders', async () => {
  const srv = await createTestServer();
  const outsideSentinel = path.join(srv.config.dataDir, 'keep-outside.txt');
  fs.writeFileSync(outsideSentinel, 'never-delete');

  try {
    const user = srv.client();
    const admin = srv.client();
    await user.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Retention User', email: 'ret@test.local', phone: '9876500111', password: 'Password123!' },
    });
    const uid = (await user.req('/api/auth/me')).data.data.user.id;
    await admin.req('/api/admin-auth/login', {
      method: 'POST',
      body: { identifier: srv.config.adminEmail, password: srv.config.adminPassword },
    });

    // Credit wallet ₹500
    await admin.req(`/api/admin/users/${uid}/wallet-adjust`, {
      method: 'POST',
      body: { type: 'credit', amount: 500, note: 'Seed wallet' },
    });

    const jpgUri = `data:image/jpeg;base64,${makeFakeValidJpegBuffer(2400).toString('base64')}`;
    const oldOrd = await user.req('/api/orders', {
      method: 'POST',
      body: { application_id: '8100000001', dob: '15/08/1998', password: 'AB12CD', state: 'Delhi', photo: jpgUri, mode: 'manual' },
    });
    assert.equal(oldOrd.status, 201);
    const oldId = oldOrd.data.data.order.id;
    const oldCode = oldOrd.data.data.order.order_code;
    await admin.req(`/api/admin/orders/${oldId}/manual-complete`, {
      method: 'POST',
      body: { message: 'Done', screenshot: jpgUri },
    });

    const freshOrd = await user.req('/api/orders', {
      method: 'POST',
      body: { application_id: '8100000002', dob: '15/08/1998', password: 'CD34EF', state: 'Delhi', photo: jpgUri, mode: 'manual' },
    });
    const freshId = freshOrd.data.data.order.id;
    const freshCode = freshOrd.data.data.order.order_code;
    await admin.req(`/api/admin/orders/${freshId}/manual-complete`, {
      method: 'POST',
      body: { message: 'Fresh done', screenshot: jpgUri },
    });

    const activeOrd = await user.req('/api/orders', {
      method: 'POST',
      body: { application_id: '8100000003', dob: '15/08/1998', password: 'EF56GH', state: 'Delhi', mode: 'manual' },
    });
    const activeId = activeOrd.data.data.order.id;

    // Backdate old order, active order, password reset, service_order (with file + challan preview), audit log, and mock order to 8 days ago.
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    const eightDaysIso = eightDaysAgo.toISOString();
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);

    const oldRow = srv.db.prepare('SELECT photo_path, screenshot_path FROM orders WHERE id = ?').get(oldId);
    const freshRow = srv.db.prepare('SELECT photo_path, screenshot_path FROM orders WHERE id = ?').get(freshId);
    const oldPhotoFull = path.join(srv.config.uploadsDir, oldRow.photo_path);
    const oldShotFull = path.join(srv.config.screenshotsDir, oldRow.screenshot_path);
    const freshPhotoFull = path.join(srv.config.uploadsDir, freshRow.photo_path);
    const freshShotFull = path.join(srv.config.screenshotsDir, freshRow.screenshot_path);
    assert.equal(fs.existsSync(oldPhotoFull), true);
    assert.equal(fs.existsSync(oldShotFull), true);

    srv.db.prepare('UPDATE orders SET created_at = ?, updated_at = ? WHERE id = ?').run(eightDaysIso, eightDaysIso, oldId);
    srv.db.prepare('UPDATE orders SET created_at = ?, updated_at = ? WHERE id = ?').run(eightDaysIso, eightDaysIso, activeId);
    srv.db.prepare(
      `INSERT INTO password_reset_orders (reset_code, order_id, user_id, application_id, ist_day, price_charged_inr, payment_status, status, created_at, updated_at)
       VALUES ('PR_OLD_1', ?, ?, '8100000001', '2026-12-19', 20, 'VERIFIED', 'SENT', ?, ?)`
    ).run(oldId, uid, eightDaysIso, eightDaysIso);

    // Seed expired service_order with main file + preview file AND verify traversal protection!
    const svcDir = path.join(srv.config.dataDir, 'service_files');
    fs.mkdirSync(svcDir, { recursive: true });
    const svcFile = 'old-result.pdf';
    const svcPreview = 'old-preview.png';
    fs.writeFileSync(path.join(svcDir, svcFile), '%PDF-1.4\n%%EOF');
    fs.writeFileSync(path.join(svcDir, svcPreview), 'png');
    srv.db.prepare(
      `INSERT INTO service_orders (order_code, user_id, service_slug, category_id, request_enc, response_json, file_path, file_mime, file_ext, price_charged_inr, status, created_at, updated_at)
       VALUES ('SV_OLD_1', ?, 'traffic-rto-challan', 'challan', 'enc', ?, ?, 'application/pdf', '.pdf', 50, 'SUCCESS', ?, ?)`
    ).run(uid, JSON.stringify({ preview_file_path: svcPreview }), svcFile, eightDaysIso, eightDaysIso);
    // Traversal sentinel row must NEVER unlink outside data/service_files/
    srv.db.prepare(
      `INSERT INTO service_orders (order_code, user_id, service_slug, category_id, request_enc, file_path, status, created_at, updated_at)
       VALUES ('SV_TRAV', ?, 'rc-details-s7', 'vehicle', 'enc', '../keep-outside.txt', 'SUCCESS', ?, ?)`
    ).run(uid, eightDaysIso, eightDaysIso);

    srv.db.prepare(
      `INSERT INTO service_audit_logs (service_slug, category_id, user_id, order_code, event, status, price_inr, summary_safe, created_at)
       VALUES ('rc-details-s7', 'vehicle', ?, 'SV_OLD_1', 'EXECUTED', 'OK', 10, 'old', ?)`
    ).run(uid, eightDaysIso);
    srv.db.prepare(
      `INSERT INTO mock_primeapi_orders (order_id, ref_id, application_id, state, dob, order_status, charged_inr, created_at)
       VALUES ('MOCK_OLD_1', 'REF_OLD_1', '8100000001', 'Delhi', '15/08/1998', 'COMPLETED', 40, ?)`
    ).run(eightDaysIso);

    // Prepare CSV with 1 expired row + 1 fresh row
    const csvPath = path.join(srv.config.dataDir, 'exports', 'manual-ll-exam-orders.csv');
    fs.mkdirSync(path.dirname(csvPath), { recursive: true });
    fs.writeFileSync(
      csvPath,
      `\uFEFFTimestamp (IST),Order Code,Customer Name,Customer Email,Customer Phone,Application Number,DOB,State,Amount (INR),Status,Has Photo,Password\r\n` +
        `"${istStamp(eightDaysAgo)}",${oldCode},Old,a@b.c,9876500111,8100000001,15/08/1998,Delhi,100.00,COMPLETED,Yes,[Encrypted]\r\n` +
        `"${istStamp(twoDaysAgo)}",${freshCode},Fresh,a@b.c,9876500111,8100000002,15/08/1998,Delhi,100.00,COMPLETED,Yes,[Encrypted]\r\n`,
      'utf8'
    );

    const balBefore = srv.db.prepare('SELECT wallet_balance_inr FROM users WHERE id = ?').get(uid).wallet_balance_inr;
    const txCountBefore = srv.db.prepare('SELECT COUNT(*) AS cnt FROM wallet_transactions WHERE user_id = ?').get(uid).cnt;

    const orderService = createOrderService(srv.db, srv.config, null);
    const result = orderService.purgeExpiredOrderData(7);

    assert.equal(result.deletedOrders, 1);
    assert.equal(result.deletedServiceOrders, 2);
    assert.equal(result.deletedServiceAudit, 1);
    assert.equal(result.deletedMockOrders, 1);
    assert.equal(result.deletedCsvRows, 1);
    assert.equal(result.skippedActiveOrders, 1);

    // Expired rows and files gone
    assert.equal(srv.db.prepare('SELECT id FROM orders WHERE id = ?').get(oldId), undefined);
    assert.equal(srv.db.prepare("SELECT id FROM password_reset_orders WHERE reset_code = 'PR_OLD_1'").get(), undefined);
    assert.equal(srv.db.prepare("SELECT id FROM service_orders WHERE order_code = 'SV_OLD_1'").get(), undefined);
    assert.equal(srv.db.prepare("SELECT id FROM service_audit_logs WHERE order_code = 'SV_OLD_1'").get(), undefined);
    assert.equal(srv.db.prepare("SELECT order_id FROM mock_primeapi_orders WHERE order_id = 'MOCK_OLD_1'").get(), undefined);
    assert.equal(fs.existsSync(oldPhotoFull), false);
    assert.equal(fs.existsSync(oldShotFull), false);
    assert.equal(fs.existsSync(path.join(svcDir, svcFile)), false);
    assert.equal(fs.existsSync(path.join(svcDir, svcPreview)), false);

    // CSV kept fresh row, dropped expired row
    const csvAfter = fs.readFileSync(csvPath, 'utf8');
    assert.equal(csvAfter.includes(oldCode), false);
    assert.equal(csvAfter.includes(freshCode), true);

    // Fresh order, active unfulfilled order, outside sentinel, wallet balance & ledger intact!
    assert.ok(srv.db.prepare('SELECT id FROM orders WHERE id = ?').get(freshId));
    assert.ok(srv.db.prepare('SELECT id FROM orders WHERE id = ?').get(activeId));
    assert.equal(fs.existsSync(freshPhotoFull), true);
    assert.equal(fs.existsSync(freshShotFull), true);
    assert.equal(fs.existsSync(outsideSentinel), true);
    assert.equal(srv.db.prepare('SELECT wallet_balance_inr FROM users WHERE id = ?').get(uid).wallet_balance_inr, balBefore);
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS cnt FROM wallet_transactions WHERE user_id = ?').get(uid).cnt, txCountBefore);

    // Retention summary audit log contains counts only (zero PII)
    const auditRow = srv.db.prepare("SELECT metadata_json FROM audit_logs WHERE action = 'system.orders_retention_purged' ORDER BY id DESC LIMIT 1").get();
    assert.ok(auditRow);
    assert.equal(auditRow.metadata_json.includes('8100000001'), false);
    assert.equal(auditRow.metadata_json.includes('ret@test.local'), false);

    // Disable check (days=0)
    assert.equal(orderService.purgeExpiredOrderData(0).disabled, true);
  } finally {
    await srv.close();
  }
});
