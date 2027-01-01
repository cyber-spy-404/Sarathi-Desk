'use strict';

const { createConfig } = require('./config');
const { openDatabase } = require('./db');
const { createApp } = require('./app');
const { createPostgresSync } = require('./services/postgresSync');
const { cleanupExpiredResetTokens } = require('./services/passwordReset');

async function main() {
  const config = createConfig();
  const { db, bootstrapAdminInfo } = openDatabase(config);
  const postgresSync = createPostgresSync(db, config);
  let activeBootstrapAdminInfo = bootstrapAdminInfo;
  let pgStatus = 'DISABLED (local SQLite only; set DATABASE_URL for Neon Postgres persistence)';
  if (postgresSync.enabled) {
    try {
      const syncRes = await postgresSync.bootstrap();
      if (syncRes.hydratedUsers > 0) {
        activeBootstrapAdminInfo = null;
        pgStatus = `NEON POSTGRES (${postgresSync.host} — hydrated ${syncRes.hydratedUsers} user(s))`;
      } else {
        pgStatus = `NEON POSTGRES (${postgresSync.host} — initialized with ${syncRes.seededUsers} user(s))`;
      }
      postgresSync.start();
    } catch (err) {
      console.error('[postgres-sync] Startup bootstrap failed (continuing with local SQLite):', String(err?.message || err).slice(0, 160));
      pgStatus = `ERROR (${postgresSync.host} — fell back to local SQLite)`;
    }
  }

  const { app, primeApi, codeNaxus, auth, qrLogin, orderService, catalogSync, mailer, mailQueue, telegram } = createApp(config, db);
  if (postgresSync.enabled) {
    app.locals.flushDurableState = () => {
      postgresSync.flushNow().catch((err) => {
        console.error('[postgres-sync] Immediate flush failed (will retry):', String(err?.message || err).slice(0, 140));
      });
    };
    app.locals.deleteDurableUser = (userId) => postgresSync.deleteUser(userId);
  }

  const server = app.listen(config.port, () => {
    console.log(`\nSarathiDesk LL Exam Portal running at ${config.baseUrl}`);
    console.log(`Admin Console: ${config.baseUrl}/admin`);
    console.log(`PrimeAPI Mode: ${primeApi.mode.toUpperCase()}${config.primeapiLiveMisconfigured ? ' (WARNING: PRIMEAPI_MODE=live but PRIMEAPI_API_KEY is empty; fell back to mock!)' : ''}`);
    console.log(`CodeNaxus Mode (Voter Link): ${codeNaxus.mode.toUpperCase()}${config.codenaxus.liveMisconfigured ? ' (WARNING: CODENAXUS_MODE=live but CODENAXUS_API_KEY is empty; fell back to mock!)' : ''}`);
    console.log(`Payment Gateway: ${config.paymentGateway.toUpperCase()}${config.payflowMisconfigured ? ' (WARNING: PAYMENT_GATEWAY=payflow incomplete; fell back to builtin in dev!)' : ''}`);
    console.log(`Persistent DB: ${pgStatus}`);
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
    console.log(`Telegram Alerts: ${telegram.logStartupStatus()}`);
    if (config.baseUrl.includes('localhost') && config.isProd) {
      console.log('WARNING: APP_BASE_URL is not set to your public HTTPS domain (email links will point to localhost).');
    }
    if (!config.disableBackgroundPoll && config.enableCatalogSync) {
      const hh = String(config.catalogSyncHourIst).padStart(2, '0');
      console.log(`Daily Service Sync: ENABLED (every day at ${hh}:00 IST)`);
    }
    if (activeBootstrapAdminInfo) {
      console.log('\n[Bootstrap Admin Account Created]');
      console.log(`  Email:    ${activeBootstrapAdminInfo.email}`);
      console.log(`  Phone:    ${activeBootstrapAdminInfo.phone}`);
      console.log(`  Password: ${activeBootstrapAdminInfo.password}`);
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
      telegram.processDueRetries().catch(() => {});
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
      telegram.processDueRetries().catch(() => {});
      if (Date.now() - lastRetentionRunMs >= 15 * 60 * 1000) {
        runRetentionSweep();
        try {
          mailQueue.pruneOldRows();
          telegram.pruneOldLogs(30);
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

  async function shutdown() {
    if (startupPollTimer) clearTimeout(startupPollTimer);
    if (pollTimer) clearInterval(pollTimer);
    if (cleanupTimer) clearInterval(cleanupTimer);
    if (stopCatalogSync) stopCatalogSync();
    await postgresSync.stop();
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

main().catch((err) => {
  console.error('[server fatal]', err?.message || err);
  process.exit(1);
});
