'use strict';

const { createConfig } = require('./config');
const { openDatabase } = require('./db');
const { createApp } = require('./app');
const { cleanupExpiredResetTokens } = require('./services/passwordReset');

function main() {
  const config = createConfig();
  const { db, bootstrapAdminInfo } = openDatabase(config);
  const { app, primeApi, auth, qrLogin, orderService, catalogSync, mailer, mailQueue } = createApp(config, db);

  const server = app.listen(config.port, () => {
    console.log(`\nSarathiDesk LL Exam Portal running at ${config.baseUrl}`);
    console.log(`Admin Console: ${config.baseUrl}/admin`);
    console.log(`PrimeAPI Mode: ${primeApi.mode.toUpperCase()}${config.primeapiLiveMisconfigured ? ' (WARNING: PRIMEAPI_MODE=live but PRIMEAPI_API_KEY is empty; fell back to mock!)' : ''}`);
    console.log(`Payment Gateway: ${config.paymentGateway.toUpperCase()}${config.payflowMisconfigured ? ' (WARNING: PAYMENT_GATEWAY=payflow incomplete; fell back to builtin in dev!)' : ''}`);
    const mailInfo = mailer.provider === 'resend'
      ? 'RESEND (HTTPS API)'
      : mailer.provider === 'brevo'
        ? 'BREVO (HTTPS API)'
        : mailer.provider === 'relay'
          ? `RELAY (Encrypted Queue -> GitHub Actions -> Own Gmail${mailQueue.canDispatch ? ', instant dispatch' : ', cron sweep'})`
          : mailer.provider === 'smtp'
            ? `SMTP (${config.smtp.host}:${config.smtp.port}${mailer.relayFallback ? ' + Relay fallback' : ''})`
            : 'DISABLED (set MAIL_RELAY_TOKEN, SMTP_*, RESEND_API_KEY, or BREVO_API_KEY)';
    console.log(`Mail Transport: ${mailInfo}`);
    if (config.baseUrl.includes('localhost') && config.isProd) {
      console.log('WARNING: APP_BASE_URL is not set to your public HTTPS domain (email links will point to localhost).');
    }
    if (!config.disableBackgroundPoll && config.enableCatalogSync) {
      const hh = String(config.catalogSyncHourIst).padStart(2, '0');
      console.log(`Daily Service Sync: ENABLED (every day at ${hh}:00 IST)`);
    }
    if (bootstrapAdminInfo) {
      console.log('\n[Bootstrap Admin Account Created]');
      console.log(`  Email:    ${bootstrapAdminInfo.email}`);
      console.log(`  Phone:    ${bootstrapAdminInfo.phone}`);
      console.log(`  Password: ${bootstrapAdminInfo.password}`);
      console.log('  (Save this password safely — it is only printed once on initial setup.)\n');
    }
  });
  // Keep persistent HTTP connections warm across bursts and proxies while limiting Slowloris hangs.
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;
  server.requestTimeout = 30000;
  server.setTimeout(35000);

  let pollTimer = null;
  let startupPollTimer = null;
  let cleanupTimer = null;
  let stopCatalogSync = null;
  if (!config.disableBackgroundPoll) {
    let lastRetentionRunMs = 0;
    const runRetentionSweep = () => {
      try {
        const res = orderService.purgeExpiredOrderData(config.orderRetentionDays);
        if (res && !res.disabled && (res.deletedOrders || res.deletedServiceOrders || res.deletedFiles || res.deletedCsvRows)) {
          console.log(
            `[retention] Purged >${res.days}d orders: ll=${res.deletedOrders}, svc=${res.deletedServiceOrders}, resets=${res.deletedResets}, audit=${res.deletedServiceAudit}, csv=${res.deletedCsvRows}, files=${res.deletedFiles}`
          );
        }
        lastRetentionRunMs = Date.now();
      } catch (err) {
        console.error('[retention] Sweep error:', err?.message || err);
      }
    };

    // Run an initial status/proof sync + 7-day retention purge 5s after startup.
    startupPollTimer = setTimeout(() => {
      orderService.pollAllActiveOrders().catch(() => {});
      runRetentionSweep();
    }, 5000);
    if (typeof startupPollTimer.unref === 'function') startupPollTimer.unref();

    pollTimer = setInterval(() => {
      orderService.pollAllActiveOrders().catch(() => {});
    }, config.statusPollIntervalMs);
    if (typeof pollTimer.unref === 'function') pollTimer.unref();

    cleanupTimer = setInterval(() => {
      qrLogin.cleanupExpired();
      auth.cleanupExpiredSessions();
      cleanupExpiredResetTokens(db);
      orderService.cleanupExpiredPhotos(config.orderRetentionDays || 7);
      if (Date.now() - lastRetentionRunMs >= 15 * 60 * 1000) {
        runRetentionSweep();
        try {
          mailQueue.pruneOldRows();
        } catch {
          // Ignore queue prune failure.
        }
      }
      try {
        const whCutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
        db.prepare('DELETE FROM webhook_events WHERE created_at < ?').run(whCutoff);
      } catch {
        // Ignore cleanup failure.
      }
    }, 60 * 1000);
    if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();

    if (config.enableCatalogSync) {
      stopCatalogSync = catalogSync.startScheduler();
    }
  }

  function shutdown() {
    if (startupPollTimer) clearTimeout(startupPollTimer);
    if (pollTimer) clearInterval(pollTimer);
    if (cleanupTimer) clearInterval(cleanupTimer);
    if (stopCatalogSync) stopCatalogSync();
    server.close(() => {
      try {
        db.close();
      } catch {
        // Ignore close error.
      }
      process.exit(0);
    });
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main();
