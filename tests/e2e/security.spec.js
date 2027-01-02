'use strict';

const { test, expect } = require('@playwright/test');
const { createTestServer } = require('../helpers');

test.describe('SarathiDesk Playwright E2E Security & Functional Suite', () => {
  let srv;

  test.beforeEach(async () => {
    srv = await createTestServer({
      ENABLE_RATE_LIMIT_IN_TEST: '1',
      RATE_LIMIT_GLOBAL_MAX: '500',
      RATE_LIMIT_AUTH_MAX: '100',
      RATE_LIMIT_AUTH_IDENTIFIER_MAX: '100',
      RATE_LIMIT_QR_CHALLENGE_MAX: '100',
      RATE_LIMIT_QR_ACTION_MAX: '100',
      RATE_LIMIT_QR_STATUS_MAX: '200',
      RATE_LIMIT_WRITE_MAX: '100',
      RATE_LIMIT_ADMIN_MAX: '300',
    });
  });

  test.afterEach(async () => {
    if (srv) await srv.close();
    srv = null;
  });

  test('OWASP A05: Security headers, strict CSP, and blocked sensitive file exposure', async ({ request, page, browser }) => {
    const res = await request.get(`${srv.baseUrl}/`);
    expect(res.status()).toBe(200);
    const headers = res.headers();
    expect(headers['content-security-policy']).toContain("script-src 'self'");
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(headers['content-security-policy']).toContain("object-src 'none'");
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['permissions-policy']).toBeTruthy();
    expect(headers['referrer-policy']).toBe('same-origin');

    const apiRes = await request.get(`${srv.baseUrl}/api/config`);
    expect(apiRes.headers()['cache-control']).toBe('no-store');
    expect(apiRes.headers()['x-ratelimit-limit']).toBeTruthy();

    // Sensitive files and traversal attempts must never leak
    const sensitivePaths = [
      '/.env',
      '/.env.example',
      '/data/sarathidesk.db',
      '/data/.secrets.json',
      '/src/config.js',
      '/package.json',
      '/tests/security.test.js',
      '/%2e%2e/.env',
      '/css/../../package.json',
    ];
    for (const p of sensitivePaths) {
      const probe = await request.get(`${srv.baseUrl}${p}`);
      expect(probe.status(), `Expected 404/400 for ${p}`).toBeGreaterThanOrEqual(400);
      expect(probe.status(), `Expected not 200 for ${p}`).not.toBe(200);
    }

    // Zero console errors or CSP violations on initial load
    const errors = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });
    await page.goto(srv.baseUrl, { waitUntil: 'networkidle' });
    await expect(page.locator('.auth-card [role="tab"]')).toHaveText(['Sign In', 'Register']);
    await expect(page.locator('#quickCheckSection .qc-svc-title')).toHaveText(['Check Challan', 'Insurance']);
    await expect(page.locator('#qcPanelChallan')).toBeHidden();
    await expect(page.locator('#qcPanelInsurance')).toBeHidden();
    await expect(page.locator('#loginSubmitBtn')).toBeVisible();
    expect(errors).toEqual([]);

    // Mobile touch taps must open Quick Check forms without auto-focusing inputs (no soft keyboard hijack).
    const touchCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    try {
      const mp = await touchCtx.newPage();
      await mp.goto(srv.baseUrl, { waitUntil: 'networkidle' });
      await mp.tap('#qcTabChallan');
      await expect(mp.locator('#qcPanelChallan')).toBeVisible();
      expect(await mp.evaluate(() => ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName || ''))).toBe(false);
      await mp.tap('#qcTabInsurance');
      await expect(mp.locator('#qcPanelInsurance')).toBeVisible();
      expect(await mp.evaluate(() => ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName || ''))).toBe(false);
    } finally {
      await touchCtx.close();
    }
  });

  test('OWASP A03: Stored/DOM XSS payloads neutralized across user portal, admin console & qr-approve', async ({ browser }) => {
    const xssName = `<img src=x onerror="window.__xss=1">`;
    const xssReason = `<script>window.__xss=2</script><svg onload="window.__xss=3">`;

    const userCtx = await browser.newContext();
    const adminCtx = await browser.newContext();
    const userPage = await userCtx.newPage();
    const adminPage = await adminCtx.newPage();

    const errors = [];
    for (const p of [userPage, adminPage]) {
      p.on('pageerror', (err) => errors.push(err.message));
      p.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
    }

    // Register user with XSS payload as Full Name
    await userPage.goto(srv.baseUrl);
    await userPage.getByRole('tab', { name: 'Register' }).click();
    await userPage.getByLabel('Full Name').fill(xssName);
    await userPage.getByLabel('Email', { exact: true }).fill('xss@test.local');
    await userPage.getByLabel('Mobile (10 digits)').fill('9876511111');
    await userPage.getByLabel('State / UT').selectOption('West Bengal');
    await userPage.getByLabel('City').fill('Kolkata');
    await userPage.getByLabel('Create Password').fill('StrongPass!123');
    await userPage.getByLabel('Confirm Password').fill('StrongPass!123');
    await userPage.getByRole('button', { name: 'Create Account' }).click();

    await expect(userPage.getByRole('heading', { name: /Welcome,/ })).toContainText(xssName);
    expect(await userPage.evaluate(() => window.__xss)).toBeUndefined();

    // Home keeps workspace tabs + full orders table hidden until explicitly opened
    await expect(userPage.locator('#dashTabsBar')).toBeHidden();
    await expect(userPage.locator('#dashPanelOrders')).toBeHidden();

    // Create ₹500 wallet top-up + submit UTR (every order deducts from wallet balance)
    await userPage.locator('#headerAddMoneyBtn').click();
    await expect(userPage.locator('#dashTabsBar')).toBeVisible();
    await userPage.getByRole('button', { name: '₹500', exact: true }).click();
    await userPage.getByRole('button', { name: 'Generate UPI QR & Add Money' }).click();
    await expect(userPage.getByRole('dialog')).toBeVisible();
    await userPage.getByLabel(/Enter UPI UTR/).fill('456789012345');
    await userPage.getByRole('button', { name: 'Submit UTR for Admin Verification' }).click();
    await expect(userPage.getByText('UTR Submitted').first()).toBeVisible();

    // Admin signs in, switches to Wallet Top-ups, sees escaped XSS Name, rejects with XSS reason
    await adminPage.goto(`${srv.baseUrl}/admin`);
    await adminPage.getByLabel('Admin Email or Mobile').fill('admin@test.local');
    await adminPage.getByLabel('Password', { exact: true }).fill('StrongAdminPassword!123');
    await adminPage.getByRole('button', { name: 'Sign In to Admin Console' }).click();
    await adminPage.getByRole('tab', { name: /Wallet Top-ups/ }).click();
    await expect(adminPage.getByText(xssName).first()).toBeVisible();
    expect(await adminPage.evaluate(() => window.__xss)).toBeUndefined();

    await adminPage.getByRole('button', { name: 'Reject', exact: true }).click();
    await adminPage.getByPlaceholder(/Explain why this UTR/).fill(xssReason);
    await adminPage.getByRole('button', { name: 'Reject Payment' }).click();
    await expect(adminPage.getByText(xssReason).first()).toBeVisible();
    expect(await adminPage.evaluate(() => window.__xss)).toBeUndefined();

    // User reloads and opens Wallet / Add Money -> XSS reject reason renders strictly as literal text
    await userPage.reload();
    await userPage.locator('#headerAddMoneyBtn').click();
    await expect(userPage.getByText(xssReason)).toBeVisible();
    expect(await userPage.evaluate(() => window.__xss)).toBeUndefined();

    // DOM XSS check on qr-approve.html query param
    await userPage.goto(`${srv.baseUrl}/qr-approve.html?token=${encodeURIComponent('"><img src=x onerror="window.__xss=5">')}`);
    await expect(userPage.getByRole('heading', { name: 'Cannot verify QR code' })).toBeVisible();
    expect(await userPage.evaluate(() => window.__xss)).toBeUndefined();

    // Verify no CSP/runtime console errors leaked from app
    expect(errors.filter((e) => !/400|Bad Request/i.test(e))).toEqual([]);
    await userCtx.close();
    await adminCtx.close();
  });

  test('OWASP A01/A07: HttpOnly cookie, zero localStorage tokens, CSRF block, QR login E2E + single-use replay block', async ({ browser }) => {
    const phoneCtx = await browser.newContext();
    const desktopCtx = await browser.newContext();
    const phonePage = await phoneCtx.newPage();
    const desktopPage = await desktopCtx.newPage();

    // Phone registers & verifies cookies/storage hygiene
    await phonePage.goto(srv.baseUrl);
    await phonePage.getByRole('tab', { name: 'Register' }).click();
    await phonePage.getByLabel('Full Name').fill('QR Tester');
    await phonePage.getByLabel('Email', { exact: true }).fill('qruser@test.local');
    await phonePage.getByLabel('Mobile (10 digits)').fill('9876522222');
    await phonePage.getByLabel('State / UT').selectOption('Delhi');
    await phonePage.getByLabel('City').fill('New Delhi');
    await phonePage.getByLabel('Create Password').fill('StrongPass!123');
    await phonePage.getByLabel('Confirm Password').fill('StrongPass!123');
    await phonePage.getByRole('button', { name: 'Create Account' }).click();
    await expect(phonePage.getByRole('heading', { name: 'Welcome, QR Tester' })).toBeVisible();

    const cookies = await phoneCtx.cookies();
    const sessionCookie = cookies.find((c) => c.name === 'll_session');
    expect(sessionCookie).toBeTruthy();
    expect(sessionCookie.httpOnly).toBe(true);
    expect(sessionCookie.sameSite).toBe('Lax');

    // Session token must NOT be visible in document.cookie or localStorage
    const storageCheck = await phonePage.evaluate(() => ({
      docCookie: document.cookie,
      lsKeys: Object.keys(localStorage),
    }));
    expect(storageCheck.docCookie).not.toContain('ll_session');
    expect(storageCheck.lsKeys.filter((k) => k !== 'sarathidesk_theme')).toEqual([]);

    // Missing CSRF token blocked via browser fetch (403) & admin endpoint blocked (403)
    const checks = await phonePage.evaluate(async () => {
      const noCsrf = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ application_id: '1122334455', dob: '15/08/1998', password: 'AB12CD', state: 'Delhi' }),
      });
      const adm = await fetch('/api/admin/overview');
      return { noCsrf: noCsrf.status, adm: adm.status };
    });
    expect(checks.noCsrf).toBe(403);
    expect(checks.adm).toBe(403);

    // Regular user CANNOT access /admin HTML or /js/admin.js in browser (receives HTTP 403 Access Denied)
    const userAdmResp = await phonePage.goto(`${srv.baseUrl}/admin`);
    expect(userAdmResp.status()).toBe(403);
    await expect(phonePage.getByRole('heading', { name: 'Access Denied' })).toBeVisible();
    const userAdmJs = await phonePage.evaluate(async () => (await fetch('/js/admin.js')).status);
    expect(userAdmJs).toBe(403);

    // Unauthenticated entry shows ONLY Sign In and Register (no QR tab, promo, Hot Services, or drawer toggle)
    await desktopPage.goto(srv.baseUrl);
    await expect(desktopPage.locator('.auth-card [role="tab"]')).toHaveText(['Sign In', 'Register']);
    await expect(desktopPage.locator('#quickCheckSection .qc-svc-title')).toHaveText(['Check Challan', 'Insurance']);
    await expect(desktopPage.locator('#qcPanelChallan')).toBeHidden();
    await expect(desktopPage.locator('#qcPanelInsurance')).toBeHidden();
    await expect(desktopPage.locator('#publicCatalogSection')).toHaveCount(0);
    await expect(desktopPage.locator('#navDrawerToggle')).toBeHidden();

    // Backend rotating QR login flow + single-use replay protection remain enforced
    const chData = await desktopPage.evaluate(async () => {
      const r = await fetch('/api/auth/qr/challenge', { method: 'POST' });
      return r.json();
    });
    expect(chData.status).toBe(true);
    expect(chData.data.qr_data_url).toMatch(/^data:image\/svg\+xml;base64,/);
    const desktopCode = String(chData.data.match_code || '').trim();
    const approveHref = chData.data.approve_url;
    expect(desktopCode).toMatch(/^\d{4}$/);

    // Phone opens QR approval link, sees matching 4-digit code, approves login
    await phonePage.goto(approveHref);
    await expect(phonePage.locator('#approveMatchCode')).toHaveText(desktopCode);
    await phonePage.getByRole('button', { name: 'Approve Login' }).click();
    await expect(phonePage.getByRole('heading', { name: 'Login Approved' })).toBeVisible();

    // Desktop automatically consumes challenge and logs in!
    const pollRes = await desktopPage.evaluate(async () => {
      const r = await fetch('/api/auth/qr/status');
      return r.json();
    });
    expect(pollRes.data.state).toBe('AUTHENTICATED');
    await desktopPage.reload();
    await expect(desktopPage.getByRole('heading', { name: 'Welcome, QR Tester' })).toBeVisible({ timeout: 10000 });

    // Replaying the same approval link is rejected
    await phonePage.goto(approveHref);
    await expect(phonePage.getByRole('heading', { name: 'Cannot verify QR code' })).toBeVisible();

    await phoneCtx.close();
    await desktopCtx.close();
  });

  test('OWASP A04: Wallet min ₹500 (mdaswifrezasarkar@oksbi), debit formatting, guard.js, mobile overflow & IDOR', async ({ browser }) => {
    const userACtx = await browser.newContext();
    const userBCtx = await browser.newContext();
    const adminCtx = await browser.newContext();
    const pageA = await userACtx.newPage();
    const pageB = await userBCtx.newPage();
    const pageAdm = await adminCtx.newPage();

    // User A registers
    await pageA.goto(srv.baseUrl);
    await pageA.getByRole('tab', { name: 'Register' }).click();
    await pageA.getByLabel('Full Name').fill('Wallet E2E');
    await pageA.getByLabel('Email', { exact: true }).fill('wallete2e@test.local');
    await pageA.getByLabel('Mobile (10 digits)').fill('9876533333');
    await pageA.getByLabel('State / UT').selectOption('West Bengal');
    await pageA.getByLabel('City').fill('Howrah');
    await pageA.getByLabel('Create Password').fill('StrongPass!123');
    await pageA.getByLabel('Confirm Password').fill('StrongPass!123');
    await pageA.getByRole('button', { name: 'Create Account' }).click();
    await expect(pageA.getByRole('heading', { name: 'Welcome, Wallet E2E' })).toBeVisible();

    // guard.js honors DEVTOOLS_GUARD_ENABLED (currently temporarily false per user request)
    const fsGuard = require('node:fs');
    const guardSource = fsGuard.readFileSync(require('node:path').join(__dirname, '..', '..', 'public', 'js', 'guard.js'), 'utf8');
    const guardActive = !/DEVTOOLS_GUARD_ENABLED\s*=\s*false/.test(guardSource);
    const guardChecks = await pageA.evaluate(() => {
      const f12 = new KeyboardEvent('keydown', { key: 'F12', cancelable: true, bubbles: true });
      document.dispatchEvent(f12);
      const bodyCtx = new MouseEvent('contextmenu', { cancelable: true, bubbles: true });
      document.body.dispatchEvent(bodyCtx);
      const inp = document.getElementById('orderSearchInput');
      const inpCtx = new MouseEvent('contextmenu', { cancelable: true, bubbles: true });
      inp.dispatchEvent(inpCtx);
      return { f12Blocked: f12.defaultPrevented, bodyCtxBlocked: bodyCtx.defaultPrevented, inputCtxBlocked: inpCtx.defaultPrevented };
    });
    expect(guardChecks).toEqual({
      f12Blocked: guardActive,
      bodyCtxBlocked: guardActive,
      inputCtxBlocked: guardActive,
    });

    // Wallet min ₹500 + UPI mdaswifrezasarkar@oksbi (workspace tabs stay hidden on Home until opened)
    await expect(pageA.locator('#dashTabsBar')).toBeHidden();
    await pageA.locator('#headerAddMoneyBtn').click();
    await expect(pageA.locator('#walletUpiBadge')).toHaveText('mdaswifrezasarkar@oksbi');
    await pageA.getByLabel('Amount to Add (₹) *').fill('300');
    await pageA.getByRole('button', { name: 'Generate UPI QR & Add Money' }).click();
    await expect(pageA.getByText('Minimum amount to add to wallet is ₹500.00.')).toBeVisible();

    await pageA.getByRole('button', { name: '₹500', exact: true }).click();
    await pageA.getByRole('button', { name: 'Generate UPI QR & Add Money' }).click();
    await expect(pageA.getByRole('dialog')).toContainText('mdaswifrezasarkar@oksbi');
    await pageA.getByLabel(/Enter UPI UTR/).fill('712345678901');
    await pageA.getByRole('button', { name: 'Submit UTR for Admin Verification' }).click();
    await expect(pageA.getByText('UTR Submitted').first()).toBeVisible();

    // Admin approves ₹500 top-up
    await pageAdm.goto(`${srv.baseUrl}/admin`);
    await pageAdm.getByLabel('Admin Email or Mobile').fill('admin@test.local');
    await pageAdm.getByLabel('Password', { exact: true }).fill('StrongAdminPassword!123');
    await pageAdm.getByRole('button', { name: 'Sign In to Admin Console' }).click();
    await pageAdm.getByRole('tab', { name: /Wallet Top-ups/ }).click();
    await pageAdm.getByRole('button', { name: 'Approve & Credit' }).click();
    await expect(pageAdm.getByText('Paid & Verified').first()).toBeVisible();

    // User A creates LL order -> ₹100.00 deducted instantly from wallet (no QR modal!) -> balance ₹400.00 and "-₹100.00" formatted cleanly!
    await pageA.reload();
    await expect(pageA.locator('#headerWalletBalance')).toHaveText('₹500.00');
    await expect(pageA.locator('.desktop-nav')).toHaveCount(0);
    await expect(pageA.locator('#quickNewOrderBtn')).toHaveCount(0);
    await pageA.getByRole('button', { name: 'Create First Order' }).click();
    await pageA.getByLabel('Application Number *').fill('9090808070');
    await pageA.getByLabel('Date of Birth *').fill('15081998');
    await pageA.getByLabel('LL Test Password (from SMS) *').fill('mn45pq');
    await expect(pageA.getByLabel('State / Union Territory *')).toHaveValue('');
    await pageA.getByLabel('State / Union Territory *').selectOption('Uttar Pradesh');
    await pageA.getByRole('button', { name: 'Pay ₹100.00 & Submit' }).click();
    await expect(pageA.locator('#headerWalletBalance')).toHaveText('₹400.00');

    await expect(pageA.locator('#heroWalletPill')).toHaveAttribute('href', '/?tab=wallet');
    await expect(pageA.locator('#headerWalletBalance')).toHaveAttribute('href', '/?tab=wallet');
    await pageA.locator('#heroWalletPill').click();
    await expect(pageA.locator('#dashPanelWallet')).toBeVisible();
    await expect(pageA.getByText('-₹100.00')).toBeVisible();

    // Wallet page hides Home overview sections (Application Status, Hot Services, Recent Orders)
    await expect(pageA.locator('#appStatusSection')).toBeHidden();
    await expect(pageA.locator('#featuredServicesSection')).toBeHidden();
    await expect(pageA.locator('#recentOrdersSection')).toBeHidden();

    // Responsive check on Wallet: zero document horizontal overflow at mobile 390x844
    await pageA.setViewportSize({ width: 390, height: 844 });
    const mobileOverflow = await pageA.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(mobileOverflow).toBe(false);

    // Return to Home -> Home sections restored & shows the 6 Hot Services
    await pageA.locator('#mobileBottomNav').getByRole('button', { name: 'Home' }).click();
    await expect(pageA.locator('#appStatusSection')).toBeVisible();
    await expect(pageA.locator('#recentOrdersSection')).toBeVisible();
    await expect(pageA.locator('#featuredServicesGrid .hot-card')).toHaveCount(6);
    await expect(pageA.locator('#serviceCategoriesList')).toHaveCount(0);
    await expect(pageA.locator('#featuredServicesGrid')).toContainText('LL Exam Pass');
    await expect(pageA.locator('#featuredServicesGrid')).not.toContainText('Manual Exam');
    await expect(pageA.locator('#featuredServicesGrid')).toContainText('Voter Card Mobile Link');
    await expect(pageA.locator('#featuredServicesGrid')).toContainText('Vehicle RC PDF S1 (HD)');
    await expect(pageA.locator('#featuredServicesGrid')).toContainText('Driving Licence PDF S1');
    await expect(pageA.locator('#featuredServicesGrid')).toContainText('PUC Certificate (OTP Assisted)');
    await expect(pageA.locator('#featuredServicesGrid')).toContainText('Traffic / RTO Challan');
    await expect(pageA.locator('#featuredServicesGrid')).not.toContainText('Traffic / RTO Challan Clearance');

    // Open slide-over All-Services Navbar Drawer on mobile (390x844) -> verify all 23 categories & expand LL Exam + Vehicle inline
    await pageA.locator('#navDrawerToggle').click();
    await expect(pageA.locator('#sdNavDrawer')).toBeVisible();
    await expect(pageA.locator('#sdNavDrawer .nav-drawer-group')).toHaveCount(23);
    await pageA.locator('#sdNavDrawer').getByRole('button', { name: /^LL Exam\b/ }).click();
    await expect(pageA.locator('#drawerCat-ll-exam')).toBeVisible();
    await expect(pageA.locator('#drawerCat-ll-exam')).toContainText('LL Exam Pass');
    await expect(pageA.locator('#drawerCat-ll-exam')).not.toContainText('Manual Exam');
    await expect(pageA.locator('#drawerCat-ll-exam')).not.toContainText('Automatic (API Exam)');
    await pageA.locator('#drawerCat-ll-exam').getByRole('link', { name: /LL Exam Pass/ }).click();
    await expect(pageA).toHaveURL(/\/services\/ll-exam-pass$/);
    await expect(pageA.locator('#svcLlAppId')).toBeVisible();
    await expect(pageA.locator('#svcLlState')).toHaveValue('');
    await expect(pageA.locator('#svcLlState option').first()).toHaveText('Select state');
    await expect(pageA.locator('#svcContent')).not.toContainText('Manual Exam');
    await expect(pageA.locator('#svcContent')).not.toContainText('Automatic (API Exam)');
    const resetPassLink = pageA.getByRole('link', { name: 'Wrong Password / Forgot Password' });
    await expect(resetPassLink).toBeVisible();
    await expect(resetPassLink).toHaveAttribute('href', '/services/ll-exam-pass-password-reset');
    await resetPassLink.hover();
    expect(await resetPassLink.evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe('none');
    await resetPassLink.click();
    await expect(pageA).toHaveURL(/\/services\/ll-exam-pass-password-reset$/);
    await expect(pageA.locator('#svcHeroTitle')).toContainText('Password Reset');
    await pageA.goBack();
    await expect(pageA).toHaveURL(/\/services\/ll-exam-pass$/);

    // Move order #1 into PROCESSING via admin and confirm live progress bar renders without Check Status button
    const procRes = await pageAdm.evaluate(async () => {
      const me = await fetch('/api/auth/me').then((r) => r.json());
      const res = await fetch('/api/admin/orders/1/simulate-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.data.csrf_token },
        body: JSON.stringify({ status: 'PROCESSING' }),
      });
      return res.status;
    });
    expect(procRes).toBe(200);
    await pageA.reload();
    await expect(pageA.locator('#svcHistoryContainer [role="progressbar"]')).toBeVisible();
    await expect(pageA.locator('#svcHistoryContainer').getByRole('button', { name: 'Check Status' })).toHaveCount(0);
    await pageA.goto(`${srv.baseUrl}/?tab=orders`);
    await expect(pageA.locator('#ordersTableContainer [role="progressbar"]')).toBeVisible();
    await expect(pageA.locator('#ordersTableContainer').getByRole('button', { name: 'Check Status' })).toHaveCount(0);
    await expect(pageA.locator('#ordersTableContainer').getByRole('button', { name: 'Receipt' })).toHaveCount(0);
    await expect(pageA.locator('#ordersTableContainer').getByRole('button', { name: 'Resend Pass' })).toHaveCount(0);
    await expect(pageA.locator('#ordersTableContainer')).toContainText('Pass MN45PQ');
    await pageA.goto(`${srv.baseUrl}/services`);
    const firstCard = pageA.locator('a.subsvc-card').first();
    await expect(firstCard).toBeVisible();
    await firstCard.hover();
    const hoverDeco = await firstCard.evaluate((el) => getComputedStyle(el).textDecorationLine);
    expect(hoverDeco).toBe('none');
    await expect(pageA.getByRole('link', { name: /Open Page/i })).toHaveCount(0);
    // Scroll position persists across page reload even when catalog renders asynchronously
    await pageA.evaluate(() => window.scrollTo({ top: 1000, behavior: 'instant' }));
    await pageA.waitForTimeout(200);
    const beforeReloadY = await pageA.evaluate(() => Math.round(window.scrollY));
    expect(beforeReloadY).toBeGreaterThanOrEqual(900);
    await pageA.reload();
    await expect(pageA.locator('a.subsvc-card').first()).toBeVisible();
    await expect.poll(async () => pageA.evaluate(() => Math.round(window.scrollY))).toBeGreaterThanOrEqual(beforeReloadY - 10);
    await pageA.goto(`${srv.baseUrl}/services/ll-exam-pass`);
    expect(await pageA.evaluate(() => Math.round(window.scrollY))).toBe(0);

    await pageA.locator('#navDrawerToggle').click();
    await pageA.locator('#sdNavDrawer').getByRole('button', { name: /^Vehicle\b/ }).click();
    await expect(pageA.locator('#drawerCat-vehicle')).toBeVisible();
    const expandedMobOverflow = await pageA.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(expandedMobOverflow).toBe(false);

    // Navigate directly from navbar drawer sub-service to dedicated page (/services/rc-details-s7)
    await pageA.setViewportSize({ width: 1440, height: 900 });
    await pageA.locator('#drawerCat-vehicle').getByRole('link', { name: /Vehicle RC Details S1/ }).click();
    await expect(pageA).toHaveURL(/\/services\/rc-details-s7$/);
    await expect(pageA.getByRole('heading', { name: 'Vehicle RC Details S1' })).toBeVisible();
    await expect(pageA.locator('#svcStatusSection')).toBeVisible();
    await pageA.getByLabel('Vehicle Number *').fill('DL01AB1234');
    await pageA.getByRole('button', { name: /Pay ₹10\.00 & Submit/ }).click();
    await expect(pageA.locator('#svcResultCard')).toContainText('VERIFIED');
    await expect(pageA.locator('#svcStatApproved')).toHaveText('1');
    await expect(pageA.locator('#svcAuditCard')).toContainText('EXECUTED');
    await expect(pageA.locator('#svcHeaderWalletBalance')).toHaveText('₹390.00');

    // Cross-user IDOR check from User B browser context
    await pageB.goto(srv.baseUrl);
    await pageB.getByRole('tab', { name: 'Register' }).click();
    await pageB.getByLabel('Full Name').fill('Other User');
    await pageB.getByLabel('Email', { exact: true }).fill('otherb@test.local');
    await pageB.getByLabel('Mobile (10 digits)').fill('9876544444');
    await pageB.getByLabel('State / UT').selectOption('Bihar');
    await pageB.getByLabel('City').fill('Patna');
    await pageB.getByLabel('Create Password').fill('StrongPass!123');
    await pageB.getByLabel('Confirm Password').fill('StrongPass!123');
    await pageB.getByRole('button', { name: 'Create Account' }).click();
    await expect(pageB.getByRole('heading', { name: 'Welcome, Other User' })).toBeVisible();

    const idor = await pageB.evaluate(async () => {
      const ord = await fetch('/api/orders/1');
      const shot = await fetch('/api/orders/1/screenshot');
      const topup = await fetch('/api/wallet/topups/1/payment-qr');
      return { ord: ord.status, shot: shot.status, topup: topup.status };
    });
    expect(idor).toEqual({ ord: 404, shot: 403, topup: 404 });

    // Admin Console Delete User flow (modal confirmation required, removes user row cleanly) + mobile card layout
    await pageAdm.locator('#admTabUsers').click();
    await expect(pageAdm.locator('#admUsersContainer .table-wrap.table-mobile-cards')).toBeVisible();
    const otherRow = pageAdm.locator('#admUsersContainer tbody tr', { hasText: 'otherb@test.local' });
    await expect(otherRow).toBeVisible();
    await expect(otherRow.locator('td').first()).toHaveAttribute('data-label', 'Name');
    await expect(otherRow.locator('td').nth(1)).toHaveAttribute('data-label', 'Email / Phone');
    await pageAdm.setViewportSize({ width: 390, height: 844 });
    expect(await pageAdm.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)).toBe(false);
    await pageAdm.setViewportSize({ width: 1280, height: 800 });
    await expect(pageAdm.locator('#admUsersContainer tbody tr', { hasText: 'admin@test.local' }).getByRole('button', { name: /Delete/ })).toHaveCount(0);
    await otherRow.getByRole('button', { name: 'Delete user Other User' }).click();
    const delConfirmBtn = pageAdm.getByRole('button', { name: 'Delete Permanently' });
    await expect(delConfirmBtn).toBeDisabled();
    await pageAdm.locator('#admDeleteConfirmEmail').fill('otherb@test.local');
    await expect(delConfirmBtn).toBeEnabled();
    await delConfirmBtn.click();
    await expect(otherRow).toHaveCount(0);

    await userACtx.close();
    await userBCtx.close();
    await adminCtx.close();
  });

  test('OWASP A07: Live rate-limiting blocks login brute-force bursts with HTTP 429', async () => {
    const strictSrv = await createTestServer({
      ENABLE_RATE_LIMIT_IN_TEST: '1',
      RATE_LIMIT_GLOBAL_MAX: '50',
      RATE_LIMIT_AUTH_MAX: '3',
      RATE_LIMIT_AUTH_IDENTIFIER_MAX: '3',
    });
    try {
      const statuses = [];
      let retryAfter = null;
      for (let i = 0; i < 4; i++) {
        const res = await fetch(`${strictSrv.baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identifier: 'nobody@test.local', password: 'WrongPassword1!' }),
        });
        statuses.push(res.status);
        if (res.status === 429) retryAfter = res.headers.get('retry-after');
      }
      expect(statuses).toEqual([401, 401, 401, 429]);
      expect(Number(retryAfter)).toBeGreaterThanOrEqual(1);
    } finally {
      await strictSrv.close();
    }
  });
});
