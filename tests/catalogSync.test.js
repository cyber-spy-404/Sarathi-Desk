'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { createTestServer } = require('./helpers');
const { createConfig } = require('../src/config');
const { openDatabase, getServiceOverrides } = require('../src/db');
const { SERVICES } = require('../src/data/primeapiCatalog');
const { msUntilNextIstHour, createCatalogSyncService } = require('../src/services/catalogSync');

test('msUntilNextIstHour schedules next occurrence of target IST hour cleanly', () => {
  // 2026-12-25 05:00:00 IST == 2026-12-24 23:30:00 UTC -> 1 hour until 06:00 IST
  const beforeMs = Date.UTC(2026, 11, 24, 23, 30, 0);
  const deltaBefore = msUntilNextIstHour(6, beforeMs);
  assert.equal(deltaBefore, 60 * 60 * 1000);

  // 2026-12-25 07:00:00 IST == 2026-12-25 01:30:00 UTC -> 23 hours until next day 06:00 IST
  const afterMs = Date.UTC(2026, 11, 25, 1, 30, 0);
  const deltaAfter = msUntilNextIstHour(6, afterMs);
  assert.equal(deltaAfter, 23 * 60 * 60 * 1000);

  // Exactly at 06:00 IST rolls to next day (24h) rather than tight-looping
  const exactMs = Date.UTC(2026, 11, 25, 0, 30, 0);
  assert.equal(msUntilNextIstHour(6, exactMs), 24 * 60 * 60 * 1000);
});

test('Legacy DB migration preserves manually disabled service_settings rows as admin_disabled = 1', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sarathidesk-mig-'));
  const dbPath = path.join(tmpDir, 'legacy.db');
  try {
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE service_settings (
        slug TEXT PRIMARY KEY,
        retail_price_inr REAL NOT NULL,
        is_enabled INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );
      INSERT INTO service_settings (slug, retail_price_inr, is_enabled, updated_at)
      VALUES ('rc-details-s7', 25, 0, '2026-12-01T00:00:00.000Z');
      INSERT INTO service_settings (slug, retail_price_inr, is_enabled, updated_at)
      VALUES ('dl-pdf-s7', 15, 1, '2026-12-01T00:00:00.000Z');
    `);
    legacy.close();

    const cfg = createConfig({ NODE_ENV: 'test', DATA_DIR: tmpDir, DB_PATH: dbPath, DISABLE_BACKGROUND_POLL: '1' });
    const { db } = openDatabase(cfg);
    try {
      const ov = getServiceOverrides(db);
      assert.equal(ov.get('rc-details-s7').admin_disabled, true);
      assert.equal(ov.get('rc-details-s7').is_enabled, false);
      assert.equal(ov.get('rc-details-s7').upstream_available, true);
      assert.equal(ov.get('dl-pdf-s7').admin_disabled, false);
      assert.equal(ov.get('dl-pdf-s7').is_enabled, true);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Daily catalog sync: disables offline services, protects admin pauses, updates wholesale price, fails safe on outage, enforces RBAC', async () => {
  const srv = await createTestServer();
  try {
    const user = srv.client();
    const admin = srv.client();

    await user.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Sync User', email: 'syncuser@test.local', phone: '9822200001', password: 'Password123!' },
    });
    await admin.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });

    // Never synced yet -> startup catch-up should run.
    assert.equal(srv.catalogSync.shouldRunStartupSync(), true);

    // RBAC: regular user blocked from sync endpoints; CSRF enforced for admin.
    assert.equal((await user.req('/api/admin/services/sync', { method: 'POST' })).status, 403);
    assert.equal((await user.req('/api/admin/services/sync-logs')).status, 403);
    assert.equal((await admin.req('/api/admin/services/sync', { method: 'POST', skipCsrf: true })).status, 403);

    // Admin manually pauses rc-details-s7 with custom price ₹25.
    const pauseRes = await admin.req('/api/admin/services/rc-details-s7', {
      method: 'PATCH',
      body: { retail_price_inr: 25, is_enabled: false },
    });
    assert.equal(pauseRes.status, 200);
    assert.equal(pauseRes.data.data.admin_disabled, true);

    // Mock upstream: dl-pdf-s7 marked available:false, gst-verify omitted, ll-exam-pass wholesale jumped to ₹40,
    // pan-to-name-dob-s7 marked available:false, rc-details-s7 reported available:true.
    let upstreamMode = 'day1';
    srv.primeApi.fetchServicesCatalog = async () => {
      if (upstreamMode === 'outage') {
        return { ok: false, httpStatus: 503, message: 'Upstream 503 outage' };
      }
      if (upstreamMode === 'empty') {
        return { ok: true, httpStatus: 200, services: [] };
      }
      return {
        ok: true,
        httpStatus: 200,
        mock: false,
        services: SERVICES.filter((s) => !(upstreamMode === 'day1' && s.slug === 'll-exam-pass')).map((s) => {
          let available = true;
          let price = s.wholesalePriceInr;
          if (upstreamMode === 'day1') {
            if (s.slug === 'dl-pdf-s7') available = false;
            if (s.slug === 'pan-to-name-dob-s7') available = false;
          } else if (upstreamMode === 'day2') {
            // Day 2: dl-pdf-s7 & ll-exam-pass come back online; ll-exam-pass wholesale updated to ₹45.
            if (s.slug === 'll-exam-pass') price = 45;
            if (s.slug === 'pan-to-name-dob-s7') available = false;
          }
          return { slug: s.slug, name: s.name, price, available };
        }),
      };
    };

    // --- Day 1 sync ---
    const sync1 = await admin.req('/api/admin/services/sync', { method: 'POST' });
    assert.equal(sync1.status, 200);
    assert.equal(sync1.data.data.sync.status, 'SUCCESS');
    assert.equal(sync1.data.data.sync.total_checked, 85);
    // Provider-paused services (dl-pdf-s7, pan-to-name-dob-s7, ll-exam-pass) auto-switch to Manual Desk and STAY active!
    // Only rc-details-s7 (admin paused) remains inactive.
    assert.equal(sync1.data.data.sync.inactive_count, 1);
    assert.equal(sync1.data.data.sync.upstream_offline_count, 3);
    assert.equal(sync1.data.data.sync.admin_paused_count, 1);
    assert.equal(srv.catalogSync.shouldRunStartupSync(), false);

    // Public catalog keeps auto-manual services enabled and NEVER leaks wholesale/upstream price.
    const pub1 = await user.req('/api/services/catalog');
    assert.equal(pub1.status, 200);
    const pubJson1 = JSON.stringify(pub1.data);
    assert.equal(pubJson1.includes('wholesalePriceInr'), false);
    assert.equal(pubJson1.includes('upstreamPriceInr'), false);
    const allPub1 = pub1.data.data.categories.flatMap((c) => c.services);
    const dlPub1 = allPub1.find((s) => s.slug === 'dl-pdf-s7');
    assert.equal(dlPub1.isEnabled, true);
    assert.equal(dlPub1.upstreamAvailable, false);
    assert.equal(dlPub1.fulfillmentMode, 'manual');
    assert.ok(pub1.data.data.lastCatalogSyncAt);

    // Admin /api/admin/alerts is RBAC-protected and lists all 3 auto-switched manual services + latest event.
    assert.equal((await user.req('/api/admin/alerts')).status, 403);
    const alerts1 = await admin.req('/api/admin/alerts');
    assert.equal(alerts1.status, 200);
    assert.equal(alerts1.data.data.offline_manual_services.length, 3);
    assert.ok(alerts1.data.data.latest_switched_event_id);
    assert.equal(alerts1.data.data.latest_switched_items.length, 3);

    // User execution of provider-paused service now routes seamlessly into Manual Desk Queue (PENDING).
    const uid = (await user.req('/api/auth/me')).data.data.user.id;
    srv.db.prepare('UPDATE users SET wallet_balance_inr = 500 WHERE id = ?').run(uid);
    const manualExec = await user.req('/api/services/dl-pdf-s7/execute', {
      method: 'POST',
      body: { params: { dl_number: 'DL0120201234567', dob: '01-01-1998', card_type: '1' } },
    });
    assert.equal(manualExec.status, 200);
    assert.equal(manualExec.data.data.order.status, 'PENDING');

    // Updating global ll_exam_price_inr while ll-exam-pass is offline must NOT set admin_disabled = 1!
    const settingsPatch = await admin.req('/api/admin/settings', {
      method: 'PATCH',
      body: { ll_exam_price_inr: 110 },
    });
    assert.equal(settingsPatch.status, 200);
    const admBeforeDay2 = (await admin.req('/api/admin/services')).data.data.services;
    assert.equal(admBeforeDay2.find((s) => s.slug === 'll-exam-pass').adminDisabled, false);

    // Admin switching an upstream-offline service back to API mode returns a warning and keeps effective is_enabled = false.
    const warnBackToApi = await admin.req('/api/admin/services/pan-to-name-dob-s7', {
      method: 'PATCH',
      body: { fulfillment_mode: 'api', is_enabled: true },
    });
    assert.equal(warnBackToApi.status, 200);
    assert.equal(warnBackToApi.data.data.is_enabled, false);
    assert.ok(warnBackToApi.data.data.warning);

    // --- Outage & Empty Fail-Safe ---
    upstreamMode = 'outage';
    const fail1 = await admin.req('/api/admin/services/sync', { method: 'POST' });
    assert.equal(fail1.status, 502);
    assert.equal(fail1.data.data.last_sync.status, 'FAILED');

    upstreamMode = 'empty';
    const fail2 = await admin.req('/api/admin/services/sync', { method: 'POST' });
    assert.equal(fail2.status, 502);

    // 83 active services untouched (only rc-details-s7 admin-paused & pan-to-name-dob-s7 manually forced back to api offline).
    const pubAfterFail = (await user.req('/api/services/catalog')).data.data.categories.flatMap((c) => c.services);
    assert.equal(pubAfterFail.filter((s) => s.isEnabled).length, 83);
    assert.equal(pubAfterFail.find((s) => s.slug === 'vehicle-insurance-request').isEnabled, true);
    assert.equal(pubAfterFail.find((s) => s.slug === 'vehicle-puc-request').isEnabled, true);
    assert.equal(pubAfterFail.find((s) => s.slug === 'traffic-rto-challan').isEnabled, true);

    // --- Day 2 sync: restores upstream_available on dl-pdf-s7 & ll-exam-pass, updates ll-exam wholesale to ₹45, KEEPS rc-details-s7 paused! ---
    upstreamMode = 'day2';
    const sync2 = await admin.req('/api/admin/services/sync', { method: 'POST' });
    assert.equal(sync2.status, 200);
    assert.equal(sync2.data.data.sync.inactive_count, 2); // rc-details-s7 (admin) + pan-to-name-dob-s7 (upstream & forced back to api)
    const adm2 = sync2.data.data.services;

    const rc2 = adm2.find((s) => s.slug === 'rc-details-s7');
    assert.equal(rc2.adminDisabled, true);
    assert.equal(rc2.isEnabled, false);
    assert.equal(rc2.retailPriceInr, 25);

    const dl2 = adm2.find((s) => s.slug === 'dl-pdf-s7');
    assert.equal(dl2.upstreamAvailable, true);
    assert.equal(dl2.isEnabled, true);

    const ll2 = adm2.find((s) => s.slug === 'll-exam-pass');
    assert.equal(ll2.upstreamAvailable, true);
    assert.equal(ll2.isEnabled, true);
    assert.equal(ll2.retailPriceInr, 110);
    assert.equal(ll2.wholesalePriceInr, 45);
    assert.equal(ll2.marginInr, 65);

    // Verify sync logs endpoint captures full audit trail (Day 2, empty fail, outage fail, Day 1).
    const logsRes = await admin.req('/api/admin/services/sync-logs?limit=10');
    assert.equal(logsRes.status, 200);
    const logs = logsRes.data.data.logs;
    assert.equal(logs.length, 4);
    assert.equal(logs[0].status, 'SUCCESS');
    assert.equal(logs[1].status, 'FAILED');
    assert.equal(logs[2].status, 'FAILED');
    assert.equal(logs[3].status, 'SUCCESS');
    assert.ok(logs[0].changes.some((c) => c.slug === 'dl-pdf-s7' && c.type === 'activated'));
    assert.ok(logs[0].changes.some((c) => c.slug === 'll-exam-pass' && c.type === 'price_changed' && c.to === 45));
    assert.ok(logs[3].changes.some((c) => c.slug === 'dl-pdf-s7' && c.type === 'switched_to_manual'));

    // Email alert fires ONCE when a service transitions online -> paused, never repeats on consecutive offline syncs.
    const sentEmails = [];
    const spyMailer = {
      enabled: true,
      sendUpstreamPausedAlertEmail: async (payload) => {
        sentEmails.push(payload);
        return { ok: true };
      },
    };
    const syncWithMail = createCatalogSyncService(
      srv.db,
      { ...srv.config, paymentApprovalEmail: 'alerts@test.local' },
      {
        mode: 'mock',
        fetchServicesCatalog: async () => ({
          ok: true,
          services: SERVICES.map((s) => ({
            slug: s.slug,
            name: s.name,
            price: s.wholesalePriceInr,
            available: s.slug !== 'gstin-full-profile',
          })),
        }),
      },
      spyMailer
    );
    const mailSync1 = await syncWithMail.syncCatalog({ reason: 'scheduled' });
    assert.equal(mailSync1.ok, true);
    assert.equal(sentEmails.length, 1);
    assert.deepEqual(sentEmails[0].services.map((s) => s.slug), ['gstin-full-profile']);
    assert.equal(sentEmails[0].to, 'alerts@test.local');
    // Second consecutive sync with same paused service does NOT duplicate email alert.
    const mailSync2 = await syncWithMail.syncCatalog({ reason: 'scheduled' });
    assert.equal(mailSync2.ok, true);
    assert.equal(sentEmails.length, 1);

    // Simulate last success being >24h old -> shouldRunStartupSync() returns true again.
    const oldTs = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    srv.db.prepare('UPDATE catalog_sync_logs SET created_at = ?').run(oldTs);
    assert.equal(srv.catalogSync.shouldRunStartupSync(), true);
  } finally {
    await srv.close();
  }
});

test('Daily catalog sync reduces custom user prices proportionally ONLY when PrimeAPI wholesale drops (0% loss floor, reduce-only, global untouched)', async () => {
  const srv = await createTestServer();
  try {
    const userA = srv.client();
    const userB = srv.client();
    const admin = srv.client();

    await userA.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Drop User A', email: 'dropa@test.local', phone: '9866600001', password: 'Password123!' },
    });
    await userB.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Floor User B', email: 'floorb@test.local', phone: '9866600002', password: 'Password123!' },
    });
    const uidA = (await userA.req('/api/auth/me')).data.data.user.id;
    const uidB = (await userB.req('/api/auth/me')).data.data.user.id;

    await admin.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });

    const { SERVICES } = require('../src/data/primeapiCatalog');
    let priceOverrides = new Map([
      ['ll-exam-pass', 40],
      ['rc-details-s7', 10],
      ['pan-to-name-dob-s7', 10],
    ]);
    srv.primeApi.fetchServicesCatalog = async () => ({
      ok: true,
      httpStatus: 200,
      code: 200,
      services: SERVICES.filter((s) => s.customFlow !== 'manual_callback').map((s) => ({
        slug: s.slug,
        name: s.name,
        price: priceOverrides.has(s.slug) ? priceOverrides.get(s.slug) : s.wholesalePriceInr,
        available: true,
      })),
    });

    // Baseline sync sets upstream_price_inr: ll-exam=40, rc=10, pan=10
    assert.equal((await admin.req('/api/admin/services/sync', { method: 'POST' })).status, 200);

    // Custom user prices:
    // - ll-exam-pass: User A = ₹80 (global ₹100)
    // - rc-details-s7: User A = ₹9 (clamps to new wholesale ₹8), User B = ₹5 (stays ₹5, never raises!)
    // - pan-to-name-dob-s7: User A = ₹15 (wholesale RISES 10->20, stays ₹15!)
    await admin.req(`/api/admin/users/${uidA}/service-prices/ll-exam-pass`, { method: 'PUT', body: { retail_price_inr: 80 } });
    await admin.req(`/api/admin/users/${uidA}/service-prices/rc-details-s7`, { method: 'PUT', body: { retail_price_inr: 9 } });
    await admin.req(`/api/admin/users/${uidB}/service-prices/rc-details-s7`, { method: 'PUT', body: { retail_price_inr: 5 } });
    await admin.req(`/api/admin/users/${uidA}/service-prices/pan-to-name-dob-s7`, { method: 'PUT', body: { retail_price_inr: 15 } });

    // Next sync: ll-exam 40->30 (-25%), rc 10->8 (-20%), pan 10->20 (+100%)
    priceOverrides = new Map([
      ['ll-exam-pass', 30],
      ['rc-details-s7', 8],
      ['pan-to-name-dob-s7', 20],
    ]);
    const syncRes = await admin.req('/api/admin/services/sync', { method: 'POST' });
    assert.equal(syncRes.status, 200);

    const findSvc = (catRes, slug) => catRes.data.data.categories.flatMap((c) => c.services).find((s) => s.slug === slug);

    // User A: ll-exam 80 * (30/40) = ₹60.00; rc clamps max(8, 9*0.8=7.2) = ₹8.00; pan stays ₹15.00
    assert.equal((await userA.req('/api/config')).data.data.ll_exam_price_inr, 60);
    assert.equal(findSvc(await userA.req('/api/services/catalog'), 'rc-details-s7').retailPriceInr, 8);
    assert.equal(findSvc(await userA.req('/api/services/catalog'), 'pan-to-name-dob-s7').retailPriceInr, 15);

    // User B: rc stays ₹5.00 (never raised on a wholesale drop!)
    assert.equal(findSvc(await userB.req('/api/services/catalog'), 'rc-details-s7').retailPriceInr, 5);

    // Global prices stay completely untouched (ll-exam ₹100, rc ₹10, pan ₹10)
    const admCatalog = (await admin.req('/api/admin/services')).data.data.services;
    assert.equal(admCatalog.find((s) => s.slug === 'll-exam-pass').retailPriceInr, 100);
    assert.equal(admCatalog.find((s) => s.slug === 'rc-details-s7').retailPriceInr, 10);

    // Sync log records the proportional user reductions transparently
    const logs = (await admin.req('/api/admin/services/sync-logs?limit=5')).data.data.logs;
    assert.ok(logs[0].changes.some((c) => c.type === 'user_price_reduced' && c.slug === 'll-exam-pass' && c.user_id === uidA && c.from === 80 && c.to === 60));
    assert.ok(logs[0].changes.some((c) => c.type === 'user_price_reduced' && c.slug === 'rc-details-s7' && c.user_id === uidA && c.from === 9 && c.to === 8));
    assert.equal(logs[0].changes.some((c) => c.type === 'user_price_reduced' && c.slug === 'rc-details-s7' && c.user_id === uidB), false);
  } finally {
    await srv.close();
  }
});
