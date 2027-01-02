'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword, generatePassword } = require('./crypto');

const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA temp_store = MEMORY;
PRAGMA cache_size = -16000;
PRAGMA mmap_size = 67108864;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  state TEXT,
  city TEXT,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  wallet_balance_inr REAL NOT NULL DEFAULT 0 CHECK (wallet_balance_inr >= 0),
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wallet_topups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  topup_code TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  amount_inr REAL NOT NULL CHECK (amount_inr > 0),
  payment_status TEXT NOT NULL DEFAULT 'UNPAID'
    CHECK (payment_status IN ('UNPAID', 'SUBMITTED', 'VERIFIED', 'REJECTED')),
  utr TEXT UNIQUE,
  payment_submitted_at TEXT,
  payment_verified_at TEXT,
  payment_verified_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  payment_reject_reason TEXT,
  receipt_token TEXT,
  gateway_provider TEXT NOT NULL DEFAULT 'builtin',
  gateway_order_no TEXT UNIQUE,
  gateway_pay_url TEXT,
  gateway_expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_topups_user_created ON wallet_topups(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_topups_status ON wallet_topups(payment_status);

CREATE TABLE IF NOT EXISTS wallet_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  type TEXT NOT NULL CHECK (type IN ('CREDIT_TOPUP', 'DEBIT_ORDER', 'CREDIT_REFUND', 'DEBIT_RESET', 'ADMIN_ADJUST')),
  amount_inr REAL NOT NULL,
  balance_after_inr REAL NOT NULL,
  ref_type TEXT,
  ref_code TEXT,
  note TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wallet_tx_user_created ON wallet_transactions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wallet_tx_type_amount ON wallet_transactions(type, amount_inr);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wtx_unique_topup_credit ON wallet_transactions(ref_type, ref_code, type) WHERE type = 'CREDIT_TOPUP' AND ref_code IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_wtx_unique_refund_credit ON wallet_transactions(ref_type, ref_code, type) WHERE type = 'CREDIT_REFUND' AND ref_code IS NOT NULL;

CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_token TEXT NOT NULL,
  login_method TEXT NOT NULL DEFAULT 'password',
  user_agent TEXT,
  ip_address TEXT,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user_last_seen ON sessions(user_id, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS qr_login_challenges (
  id TEXT PRIMARY KEY,
  nonce_hash TEXT NOT NULL,
  poll_secret_hash TEXT NOT NULL,
  match_code TEXT NOT NULL,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'SCANNED', 'APPROVED', 'DENIED', 'CONSUMED', 'EXPIRED')),
  approved_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  requester_ip TEXT,
  requester_ua TEXT,
  approver_ip TEXT,
  approver_ua TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  approved_at TEXT,
  consumed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_qr_expires ON qr_login_challenges(expires_at);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  requester_ip TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pwd_reset_user ON password_reset_tokens(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pwd_reset_expires ON password_reset_tokens(expires_at);

CREATE TABLE IF NOT EXISTS webhook_events (
  event_hash TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  event TEXT NOT NULL,
  order_no TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_webhook_events_created ON webhook_events(created_at DESC);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_code TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  application_id TEXT NOT NULL,
  dob TEXT NOT NULL,
  ll_password_enc TEXT NOT NULL,
  state TEXT NOT NULL,
  photo_path TEXT,
  photo_mime TEXT,
  price_charged_inr REAL NOT NULL,
  wholesale_cost_inr REAL,
  payment_status TEXT NOT NULL DEFAULT 'UNPAID'
    CHECK (payment_status IN ('UNPAID', 'SUBMITTED', 'VERIFIED', 'REJECTED', 'REFUNDED')),
  payment_method TEXT NOT NULL DEFAULT 'upi_qr'
    CHECK (payment_method IN ('upi_qr', 'wallet')),
  utr TEXT UNIQUE,
  payment_submitted_at TEXT,
  payment_verified_at TEXT,
  payment_verified_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  payment_reject_reason TEXT,
  receipt_token TEXT,
  gateway_provider TEXT NOT NULL DEFAULT 'builtin',
  gateway_order_no TEXT,
  gateway_pay_url TEXT,
  gateway_expires_at TEXT,
  order_status TEXT NOT NULL DEFAULT 'AWAITING_PAYMENT'
    CHECK (order_status IN (
      'AWAITING_PAYMENT',
      'PAYMENT_SUBMITTED',
      'PAYMENT_REJECTED',
      'SUBMITTING',
      'SUBMISSION_FAILED',
      'PENDING',
      'PROCESSING',
      'COMPLETED',
      'REJECTED',
      'CANCELLED'
    )),
  primeapi_order_id TEXT UNIQUE,
  primeapi_ref_id TEXT,
  primeapi_served_by TEXT,
  primeapi_remark TEXT,
  primeapi_message TEXT,
  primeapi_last_error TEXT,
  screenshot_available INTEGER NOT NULL DEFAULT 0,
  screenshot_path TEXT,
  screenshot_mime TEXT,
  primeapi_refunded INTEGER NOT NULL DEFAULT 0,
  user_refunded INTEGER NOT NULL DEFAULT 0,
  last_status_check_at TEXT,
  processed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_user_status_created ON orders(user_id, order_status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_active_poll ON orders(order_status, primeapi_order_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(order_status);
CREATE INDEX IF NOT EXISTS idx_orders_app_id ON orders(application_id);

CREATE TABLE IF NOT EXISTS password_reset_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reset_code TEXT NOT NULL UNIQUE,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  application_id TEXT NOT NULL,
  ist_day TEXT NOT NULL,
  price_charged_inr REAL NOT NULL,
  wholesale_cost_inr REAL,
  payment_status TEXT NOT NULL DEFAULT 'UNPAID'
    CHECK (payment_status IN ('UNPAID', 'SUBMITTED', 'VERIFIED', 'REJECTED', 'REFUNDED')),
  utr TEXT UNIQUE,
  payment_submitted_at TEXT,
  payment_verified_at TEXT,
  payment_verified_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  payment_reject_reason TEXT,
  status TEXT NOT NULL DEFAULT 'AWAITING_PAYMENT'
    CHECK (status IN (
      'AWAITING_PAYMENT',
      'PAYMENT_SUBMITTED',
      'PAYMENT_REJECTED',
      'SUBMITTING',
      'SUBMISSION_FAILED',
      'SENT',
      'REJECTED'
    )),
  primeapi_ref_id TEXT,
  primeapi_message TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_resets_order ON password_reset_orders(order_id);
CREATE INDEX IF NOT EXISTS idx_resets_status ON password_reset_orders(status);
CREATE INDEX IF NOT EXISTS idx_resets_app_day ON password_reset_orders(application_id, ist_day);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  ip_address TEXT,
  metadata_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);

-- Persistent sandbox state so mock PrimeAPI mode behaves identically across restarts.
CREATE TABLE IF NOT EXISTS mock_primeapi_wallet (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  balance_inr REAL NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mock_primeapi_orders (
  order_id TEXT PRIMARY KEY,
  ref_id TEXT NOT NULL,
  application_id TEXT NOT NULL,
  state TEXT NOT NULL,
  dob TEXT NOT NULL,
  order_status TEXT NOT NULL,
  charged_inr REAL NOT NULL,
  refunded INTEGER NOT NULL DEFAULT 0,
  remark TEXT,
  message TEXT,
  screenshot_available INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  processed_at TEXT
);

CREATE TABLE IF NOT EXISTS service_settings (
  slug TEXT PRIMARY KEY,
  retail_price_inr REAL NOT NULL CHECK (retail_price_inr >= 0),
  is_enabled INTEGER NOT NULL DEFAULT 1,
  upstream_available INTEGER NOT NULL DEFAULT 1,
  upstream_price_inr REAL,
  admin_disabled INTEGER NOT NULL DEFAULT 0,
  fulfillment_mode TEXT NOT NULL DEFAULT 'api' CHECK (fulfillment_mode IN ('api', 'manual')),
  last_synced_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_service_prices (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  service_slug TEXT NOT NULL,
  retail_price_inr REAL NOT NULL CHECK (retail_price_inr >= 0),
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, service_slug)
);
CREATE INDEX IF NOT EXISTS idx_user_svc_prices_user ON user_service_prices(user_id);

CREATE TABLE IF NOT EXISTS catalog_sync_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mode TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT 'scheduled',
  status TEXT NOT NULL CHECK (status IN ('SUCCESS', 'FAILED')),
  total_checked INTEGER NOT NULL DEFAULT 0,
  active_count INTEGER NOT NULL DEFAULT 0,
  inactive_count INTEGER NOT NULL DEFAULT 0,
  changes_json TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_catalog_sync_created ON catalog_sync_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS quick_check_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_code TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('challan', 'insurance')),
  vehicle_number TEXT NOT NULL,
  phone_enc TEXT NOT NULL,
  phone_masked TEXT NOT NULL,
  rc_path TEXT,
  rc_mime TEXT,
  rc_ext TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'CONTACTED', 'CLOSED')),
  admin_note TEXT,
  requester_ip TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_quick_checks_status_created ON quick_check_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_quick_checks_created ON quick_check_requests(created_at DESC);

CREATE TABLE IF NOT EXISTS service_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_code TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  service_slug TEXT NOT NULL,
  category_id TEXT NOT NULL,
  request_enc TEXT NOT NULL,
  request_summary TEXT,
  response_json TEXT,
  file_path TEXT,
  file_mime TEXT,
  file_ext TEXT,
  price_charged_inr REAL NOT NULL DEFAULT 0,
  wholesale_cost_inr REAL,
  refunded INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('SUBMITTING', 'SUCCESS', 'PENDING', 'FAILED', 'REFUNDED')),
  primeapi_ref_id TEXT,
  primeapi_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_svc_orders_user_created ON service_orders(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_svc_orders_created ON service_orders(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_svc_orders_user_status ON service_orders(user_id, status);
CREATE INDEX IF NOT EXISTS idx_svc_orders_user_slug_status ON service_orders(user_id, service_slug, status);
CREATE INDEX IF NOT EXISTS idx_svc_orders_slug ON service_orders(service_slug);
CREATE INDEX IF NOT EXISTS idx_svc_orders_status ON service_orders(status);

CREATE TABLE IF NOT EXISTS service_audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  service_slug TEXT NOT NULL,
  category_id TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  order_code TEXT,
  event TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('OK', 'PENDING', 'FAILED', 'BLOCKED', 'REFUNDED')),
  price_inr REAL NOT NULL DEFAULT 0,
  provider_ref TEXT,
  duration_ms INTEGER,
  summary_safe TEXT,
  ip_address TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_svc_audit_slug_created ON service_audit_logs(service_slug, created_at DESC);

CREATE TABLE IF NOT EXISTS mail_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'claimed', 'sent', 'failed')),
  payload_enc TEXT,
  claim_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  next_attempt_at TEXT NOT NULL,
  claimed_at TEXT,
  sent_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mail_queue_status_next ON mail_queue(status, next_attempt_at, id);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_push_subs_user ON push_subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_push_subs_role ON push_subscriptions(role);

CREATE TABLE IF NOT EXISTS telegram_notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dedupe_key TEXT NOT NULL,
  request_type TEXT NOT NULL,
  request_ref TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  message_html TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'RETRYING', 'SENT', 'FAILED')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 4,
  next_attempt_at TEXT,
  last_attempt_at TEXT,
  sent_at TEXT,
  telegram_message_id TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(dedupe_key, chat_id)
);
CREATE INDEX IF NOT EXISTS idx_tg_notif_status_next ON telegram_notifications(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_tg_notif_ref ON telegram_notifications(request_ref);
CREATE INDEX IF NOT EXISTS idx_tg_notif_created ON telegram_notifications(created_at DESC);

CREATE TABLE IF NOT EXISTS sync_meta (
  key TEXT PRIMARY KEY,
  value INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO sync_meta (key, value) VALUES ('rev', 0);

CREATE TRIGGER IF NOT EXISTS trg_sync_users_ins AFTER INSERT ON users BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_users_upd AFTER UPDATE ON users BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_users_del AFTER DELETE ON users BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_topups_ins AFTER INSERT ON wallet_topups BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_topups_upd AFTER UPDATE ON wallet_topups BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_topups_del AFTER DELETE ON wallet_topups BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_wtx_ins AFTER INSERT ON wallet_transactions BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_wtx_upd AFTER UPDATE ON wallet_transactions BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_wtx_del AFTER DELETE ON wallet_transactions BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_settings_ins AFTER INSERT ON settings BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_settings_upd AFTER UPDATE ON settings BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_settings_del AFTER DELETE ON settings BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_svcset_ins AFTER INSERT ON service_settings BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_svcset_upd AFTER UPDATE ON service_settings BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_svcset_del AFTER DELETE ON service_settings BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_usp_ins AFTER INSERT ON user_service_prices BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_usp_upd AFTER UPDATE ON user_service_prices BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_usp_del AFTER DELETE ON user_service_prices BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_orders_ins AFTER INSERT ON orders BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_orders_upd AFTER UPDATE ON orders BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_orders_del AFTER DELETE ON orders BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_svc_orders_ins AFTER INSERT ON service_orders BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_svc_orders_upd AFTER UPDATE ON service_orders BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_svc_orders_del AFTER DELETE ON service_orders BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_resets_ins AFTER INSERT ON password_reset_orders BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_resets_upd AFTER UPDATE ON password_reset_orders BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_resets_del AFTER DELETE ON password_reset_orders BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_push_subs_ins AFTER INSERT ON push_subscriptions BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_push_subs_upd AFTER UPDATE ON push_subscriptions BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_push_subs_del AFTER DELETE ON push_subscriptions BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_tg_notif_ins AFTER INSERT ON telegram_notifications BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_tg_notif_upd AFTER UPDATE ON telegram_notifications BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE TRIGGER IF NOT EXISTS trg_sync_tg_notif_del AFTER DELETE ON telegram_notifications BEGIN UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'; END;
CREATE INDEX IF NOT EXISTS idx_svc_audit_user_created ON service_audit_logs(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_svc_audit_created ON service_audit_logs(created_at DESC);
`;

function openDatabase(config) {
  fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
  fs.mkdirSync(config.uploadsDir, { recursive: true });
  fs.mkdirSync(config.screenshotsDir, { recursive: true });
  fs.mkdirSync(path.join(config.dataDir, 'service_files'), { recursive: true });

  const db = new DatabaseSync(config.dbPath);
  db.exec(SCHEMA_SQL);

  // Additive migrations for pre-existing local DBs.
  const qrCols = db.prepare('PRAGMA table_info(qr_login_challenges)').all();
  if (!qrCols.some((c) => c.name === 'failed_attempts')) {
    db.exec('ALTER TABLE qr_login_challenges ADD COLUMN failed_attempts INTEGER NOT NULL DEFAULT 0');
  }
  const userCols = db.prepare('PRAGMA table_info(users)').all();
  if (!userCols.some((c) => c.name === 'wallet_balance_inr')) {
    db.exec('ALTER TABLE users ADD COLUMN wallet_balance_inr REAL NOT NULL DEFAULT 0');
  }
  if (!userCols.some((c) => c.name === 'state')) {
    db.exec('ALTER TABLE users ADD COLUMN state TEXT');
  }
  if (!userCols.some((c) => c.name === 'city')) {
    db.exec('ALTER TABLE users ADD COLUMN city TEXT');
  }
  const orderCols = db.prepare('PRAGMA table_info(orders)').all();
  if (!orderCols.some((c) => c.name === 'payment_method')) {
    db.exec("ALTER TABLE orders ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'upi_qr'");
  }
  if (!orderCols.some((c) => c.name === 'gateway_provider')) {
    db.exec("ALTER TABLE orders ADD COLUMN gateway_provider TEXT NOT NULL DEFAULT 'builtin'");
  }
  if (!orderCols.some((c) => c.name === 'gateway_order_no')) {
    db.exec('ALTER TABLE orders ADD COLUMN gateway_order_no TEXT');
  }
  if (!orderCols.some((c) => c.name === 'gateway_pay_url')) {
    db.exec('ALTER TABLE orders ADD COLUMN gateway_pay_url TEXT');
  }
  if (!orderCols.some((c) => c.name === 'gateway_expires_at')) {
    db.exec('ALTER TABLE orders ADD COLUMN gateway_expires_at TEXT');
  }
  const topupCols = db.prepare('PRAGMA table_info(wallet_topups)').all();
  if (!topupCols.some((c) => c.name === 'gateway_provider')) {
    db.exec("ALTER TABLE wallet_topups ADD COLUMN gateway_provider TEXT NOT NULL DEFAULT 'builtin'");
  }
  if (!topupCols.some((c) => c.name === 'gateway_order_no')) {
    db.exec('ALTER TABLE wallet_topups ADD COLUMN gateway_order_no TEXT');
  }
  if (!topupCols.some((c) => c.name === 'gateway_pay_url')) {
    db.exec('ALTER TABLE wallet_topups ADD COLUMN gateway_pay_url TEXT');
  }
  if (!topupCols.some((c) => c.name === 'gateway_expires_at')) {
    db.exec('ALTER TABLE wallet_topups ADD COLUMN gateway_expires_at TEXT');
  }
  const svcCols = db.prepare('PRAGMA table_info(service_settings)').all();
  if (!svcCols.some((c) => c.name === 'upstream_available')) {
    db.exec('ALTER TABLE service_settings ADD COLUMN upstream_available INTEGER NOT NULL DEFAULT 1');
  }
  if (!svcCols.some((c) => c.name === 'upstream_price_inr')) {
    db.exec('ALTER TABLE service_settings ADD COLUMN upstream_price_inr REAL');
  }
  if (!svcCols.some((c) => c.name === 'admin_disabled')) {
    db.exec('ALTER TABLE service_settings ADD COLUMN admin_disabled INTEGER NOT NULL DEFAULT 0');
    db.exec('UPDATE service_settings SET admin_disabled = CASE WHEN is_enabled = 0 THEN 1 ELSE 0 END');
  }
  if (!svcCols.some((c) => c.name === 'last_synced_at')) {
    db.exec('ALTER TABLE service_settings ADD COLUMN last_synced_at TEXT');
  }
  if (!svcCols.some((c) => c.name === 'fulfillment_mode')) {
    db.exec("ALTER TABLE service_settings ADD COLUMN fulfillment_mode TEXT NOT NULL DEFAULT 'api'");
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_gateway_order_no ON orders(gateway_order_no)');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_topups_gateway_order_no ON wallet_topups(gateway_order_no)');
  db.exec('PRAGMA optimize');

  const now = new Date().toISOString();

  // Seed editable business settings if missing.
  const seedSetting = db.prepare(
    'INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)'
  );
  seedSetting.run('ll_exam_price_inr', String(config.defaultLlExamPriceInr), now);
  seedSetting.run('password_reset_price_inr', String(config.defaultPasswordResetPriceInr), now);
  seedSetting.run('min_wallet_topup_inr', String(config.defaultMinWalletTopupInr), now);
  seedSetting.run('upi_id', config.defaultUpiId, now);
  seedSetting.run('upi_payee_name', config.defaultUpiPayeeName, now);

  // Upgrade placeholder UPI ID in existing local DBs to the configured default UPI ID.
  db.prepare("UPDATE settings SET value = ?, updated_at = ? WHERE key = 'upi_id' AND value = 'merchant@upi'").run(
    config.defaultUpiId,
    now
  );

  // Seed mock PrimeAPI wallet matching the inspected live account balance (₹40.00 -> ₹100.00 in sandbox).
  db.prepare(
    'INSERT OR IGNORE INTO mock_primeapi_wallet (id, balance_inr, updated_at) VALUES (1, ?, ?)'
  ).run(500.0, now);

  // Bootstrap admin account only if none exists yet.
  let bootstrapAdminInfo = null;
  const existingAdmin = db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get();
  if (!existingAdmin) {
    const generated = !config.adminPassword;
    const password = config.adminPassword || generatePassword(18);
    const passwordHash = hashPassword(password);
    db.prepare(
      `INSERT INTO users (name, email, phone, password_hash, role, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'admin', 1, ?, ?)`
    ).run(config.adminName, config.adminEmail, config.adminPhone, passwordHash, now, now);

    bootstrapAdminInfo = {
      email: config.adminEmail,
      phone: config.adminPhone,
      password: generated ? password : '(from ADMIN_PASSWORD env)',
      generated,
    };
  }

  return { db, bootstrapAdminInfo };
}

// Per-DB cached prepared statements (avoids re-parsing SQL on hot paths).
const stmtCache = new WeakMap();

function prepareCached(db, sql) {
  let map = stmtCache.get(db);
  if (!map) {
    map = new Map();
    stmtCache.set(db, map);
  }
  let stmt = map.get(sql);
  if (!stmt) {
    stmt = db.prepare(sql);
    map.set(sql, stmt);
  }
  return stmt;
}

// Per-DB monotonic version bumped whenever settings, service overrides, or per-user prices change.
const catalogVersionMap = new WeakMap();

function getCatalogVersion(db) {
  return catalogVersionMap.get(db) || 1;
}

function bumpCatalogVersion(db) {
  catalogVersionMap.set(db, getCatalogVersion(db) + 1);
}

// Per-DB in-memory settings cache (invalidated immediately on updateSettings).
const settingsCache = new WeakMap();

function getSettings(db) {
  const cached = settingsCache.get(db);
  if (cached) return { ...cached };
  const rows = prepareCached(db, 'SELECT key, value FROM settings').all();
  const map = {};
  for (const row of rows) map[row.key] = row.value;
  const parsed = {
    ll_exam_price_inr: Number(map.ll_exam_price_inr ?? 100),
    password_reset_price_inr: Number(map.password_reset_price_inr ?? 20),
    min_wallet_topup_inr: Number(map.min_wallet_topup_inr ?? 500),
    upi_id: map.upi_id || 'mdaswifrezasarkar@oksbi',
    upi_payee_name: map.upi_payee_name || 'SarathiDesk Services',
  };
  settingsCache.set(db, parsed);
  return { ...parsed };
}

function updateSettings(db, patch) {
  const now = new Date().toISOString();
  const stmt = prepareCached(
    db,
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  );
  for (const [k, v] of Object.entries(patch)) {
    stmt.run(k, String(v), now);
  }
  settingsCache.delete(db);
  bumpCatalogVersion(db);
  return getSettings(db);
}

const serviceOverridesCache = new WeakMap();

function invalidateServiceOverridesCache(db) {
  serviceOverridesCache.delete(db);
  bumpCatalogVersion(db);
}

function getServiceOverrides(db) {
  const cached = serviceOverridesCache.get(db);
  if (cached) return cached;
  const rows = prepareCached(
    db,
    'SELECT slug, retail_price_inr, is_enabled, upstream_available, upstream_price_inr, admin_disabled, fulfillment_mode, last_synced_at FROM service_settings'
  ).all();
  const map = new Map();
  for (const row of rows) {
    const upstreamAvailable = row.upstream_available === null || row.upstream_available === undefined ? true : Boolean(row.upstream_available);
    const adminDisabled = Boolean(row.admin_disabled);
    const fulfillmentMode = row.fulfillment_mode === 'manual' ? 'manual' : 'api';
    map.set(row.slug, {
      retail_price_inr: Number(row.retail_price_inr),
      is_enabled: (fulfillmentMode === 'manual' || upstreamAvailable) && !adminDisabled,
      upstream_available: upstreamAvailable,
      upstream_price_inr:
        row.upstream_price_inr !== null && row.upstream_price_inr !== undefined
          ? Number(row.upstream_price_inr)
          : null,
      admin_disabled: adminDisabled,
      fulfillment_mode: fulfillmentMode,
      last_synced_at: row.last_synced_at || null,
    });
  }
  serviceOverridesCache.set(db, map);
  return map;
}

function updateServiceOverride(db, slug, patch = {}) {
  const now = new Date().toISOString();
  const existing = db.prepare('SELECT * FROM service_settings WHERE slug = ? LIMIT 1').get(slug);

  const retailPrice = patch.retail_price_inr !== undefined
    ? Math.round(Number(patch.retail_price_inr) * 100) / 100
    : existing
      ? Number(existing.retail_price_inr)
      : 0;
  const upstreamAvailable = patch.upstream_available !== undefined
    ? (patch.upstream_available ? 1 : 0)
    : existing
      ? (existing.upstream_available ? 1 : 0)
      : 1;
  const upstreamPrice = patch.upstream_price_inr !== undefined
    ? (patch.upstream_price_inr === null ? null : Math.round(Number(patch.upstream_price_inr) * 100) / 100)
    : existing && existing.upstream_price_inr !== null
      ? Number(existing.upstream_price_inr)
      : null;
  let adminDisabled;
  if (patch.admin_disabled !== undefined) {
    adminDisabled = patch.admin_disabled ? 1 : 0;
  } else if (patch.is_enabled !== undefined) {
    adminDisabled = patch.is_enabled ? 0 : 1;
  } else {
    adminDisabled = existing ? (existing.admin_disabled ? 1 : 0) : 0;
  }
  const fulfillmentMode = patch.fulfillment_mode !== undefined
    ? (patch.fulfillment_mode === 'manual' ? 'manual' : 'api')
    : existing && existing.fulfillment_mode === 'manual'
      ? 'manual'
      : 'api';
  const lastSyncedAt = patch.last_synced_at !== undefined
    ? patch.last_synced_at
    : existing
      ? existing.last_synced_at
      : null;
  const effectiveEnabled = (fulfillmentMode === 'manual' || upstreamAvailable) && !adminDisabled ? 1 : 0;

  db.prepare(
    `INSERT INTO service_settings (slug, retail_price_inr, is_enabled, upstream_available, upstream_price_inr, admin_disabled, fulfillment_mode, last_synced_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(slug) DO UPDATE SET
       retail_price_inr = excluded.retail_price_inr,
       is_enabled = excluded.is_enabled,
       upstream_available = excluded.upstream_available,
       upstream_price_inr = excluded.upstream_price_inr,
       admin_disabled = excluded.admin_disabled,
       fulfillment_mode = excluded.fulfillment_mode,
       last_synced_at = excluded.last_synced_at,
       updated_at = excluded.updated_at`
  ).run(slug, retailPrice, effectiveEnabled, upstreamAvailable, upstreamPrice, adminDisabled, fulfillmentMode, lastSyncedAt, now);
  invalidateServiceOverridesCache(db);
  return getServiceOverrides(db).get(slug);
}

const userServicePricesCache = new WeakMap();

function invalidateUserServicePricesCache(db, userId = null) {
  bumpCatalogVersion(db);
  const perUser = userServicePricesCache.get(db);
  if (!perUser) return;
  if (userId === null || userId === undefined) perUser.clear();
  else perUser.delete(Number(userId));
}

function getUserServicePrices(db, userId) {
  if (!userId) return new Map();
  const uid = Number(userId);
  let perUser = userServicePricesCache.get(db);
  if (!perUser) {
    perUser = new Map();
    userServicePricesCache.set(db, perUser);
  }
  const cached = perUser.get(uid);
  if (cached) return cached;
  const rows = prepareCached(
    db,
    'SELECT service_slug, retail_price_inr FROM user_service_prices WHERE user_id = ?'
  ).all(uid);
  const map = new Map();
  for (const row of rows) {
    map.set(row.service_slug, Math.round(Number(row.retail_price_inr) * 100) / 100);
  }
  perUser.set(uid, map);
  return map;
}

function setUserServicePrice(db, userId, slug, retailPriceInr, updatedBy = null) {
  const uid = Number(userId);
  const price = Math.round(Number(retailPriceInr) * 100) / 100;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO user_service_prices (user_id, service_slug, retail_price_inr, updated_by, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id, service_slug) DO UPDATE SET
       retail_price_inr = excluded.retail_price_inr,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`
  ).run(uid, slug, price, updatedBy, now);
  invalidateUserServicePricesCache(db, uid);
  return price;
}

function deleteUserServicePrice(db, userId, slug) {
  const uid = Number(userId);
  const info = db
    .prepare('DELETE FROM user_service_prices WHERE user_id = ? AND service_slug = ?')
    .run(uid, slug);
  invalidateUserServicePricesCache(db, uid);
  return info.changes;
}

function clearUserServicePrices(db, userId) {
  const uid = Number(userId);
  const info = db.prepare('DELETE FROM user_service_prices WHERE user_id = ?').run(uid);
  invalidateUserServicePricesCache(db, uid);
  return info.changes;
}

function countUserServicePrices(db) {
  const rows = db
    .prepare('SELECT user_id, COUNT(*) AS cnt FROM user_service_prices GROUP BY user_id')
    .all();
  const map = new Map();
  for (const r of rows) map.set(Number(r.user_id), Number(r.cnt));
  return map;
}

function runInTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback errors if connection closed.
    }
    throw err;
  }
}

module.exports = {
  openDatabase,
  prepareCached,
  getCatalogVersion,
  bumpCatalogVersion,
  getSettings,
  updateSettings,
  getServiceOverrides,
  updateServiceOverride,
  invalidateServiceOverridesCache,
  getUserServicePrices,
  setUserServicePrice,
  deleteUserServicePrice,
  clearUserServicePrices,
  countUserServicePrices,
  invalidateUserServicePricesCache,
  runInTransaction,
};
