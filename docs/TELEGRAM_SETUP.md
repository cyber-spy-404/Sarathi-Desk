# Telegram Dual-Admin Instant Notification Setup

SarathiDesk delivers independent private Telegram alerts simultaneously to **two (or more) administrators** immediately after any request is saved in the database — covering:

- Wallet Top-up requests & UTR payment submissions
- LL Exam orders (API, Manual Desk, and UPI payment submissions)
- Password Reset payment requests
- All Manual Desk & catalog requests (Insurance, PUC, Traffic / RTO Challan quotes & payments, auto-manual services)
- Provider-paused service auto-switches to Manual Desk

Database persistence always completes first. If Telegram is temporarily unreachable, the customer request still succeeds, and the backend automatically retries with exponential backoff (respecting HTTP `429 retry_after`).

---

## 1. Create a Telegram Bot via `@BotFather`

1. Open Telegram and search for **`@BotFather`** (verified blue check).
2. Send `/newbot`.
3. Choose a display name (e.g. `SarathiDesk Alerts`).
4. Choose a username ending in `bot` (e.g. `amarsarathi_alerts_bot`).
5. Copy the **HTTP API Bot Token** (looks like `123456789:AAH...`). Keep it strictly secret — never put it in frontend code or commit it to Git.

## 2. Start the Bot from BOTH Administrator Accounts

Telegram bots **cannot** message a user until that user starts a chat with the bot first.

1. Open your bot's link (`https://t.me/<your_bot_username>`) from **Admin 1**'s Telegram account and tap **Start** (or send `/start`).
2. Repeat the exact same step from **Admin 2**'s Telegram account.

## 3. Obtain Both Numeric Chat IDs

Use either method (repeat for both accounts):

- **Option A (Official `getUpdates`):**
  1. After both admins send `/start` to your bot, open this URL in a browser (replace `<TOKEN>`):
     ```
     https://api.telegram.org/bot<TOKEN>/getUpdates
     ```
  2. Look for each `"chat": { "id": 123456789, ... }` entry — copy the numeric `id` for Admin 1 and Admin 2.
- **Option B (`@userinfobot`):**
  Message `@userinfobot` from each Telegram account and copy the numeric **Id**.

> You can add more admins later simply by having them tap **Start** on the bot and appending their numeric Chat ID (comma-separated, up to 10 admins).

## 4. Configure Environment Variables

### Local (`.env` — ignored by Git)
```env
TELEGRAM_BOT_TOKEN=123456789:AAH...YOUR_TOKEN
TELEGRAM_ADMIN_CHAT_IDS=111111111,222222222
TELEGRAM_TIMEOUT_MS=8000
TELEGRAM_MAX_RETRIES=4
```

### Render Production
1. Open your Render service → **Environment**.
2. Add `TELEGRAM_BOT_TOKEN` and `TELEGRAM_ADMIN_CHAT_IDS` (comma-separated, no spaces needed).
3. Save — Render restarts automatically and logs:
   ```
   Telegram Alerts: ENABLED (2 admin chat(s): 111•••11, 222•••22)
   ```
   *(The bot token is never printed in logs.)*

## 5. Verify Dual-Admin Delivery

1. Sign in to **Admin Console** (`/admin`) → open the **Audit Log** tab.
2. Check **Telegram Dual-Admin Alerts** shows **Active (2 Admins)**.
3. Click **Send Test Alert**.
4. Confirm **both** Admin 1 and Admin 2 receive independent private messages simultaneously.
5. Check the delivery history table shows `Sent` (`1/4`) for both masked Chat IDs. Any failed or retrying alert shows a redacted error message and a **Retry** button.

## 6. Automated Tests

Automated tests strictly use mocked `fetch` responses and never message real administrators:

```bash
node --test tests/telegram.test.js
npm test
```

## 7. Troubleshooting

| Symptom | Cause / Fix |
| :--- | :--- |
| `Config Warning: TELEGRAM_BOT_TOKEN format is invalid` | Recheck the token copied from `@BotFather` (digits, colon, token string). |
| `Forbidden: bot was blocked by the user` | Admin blocked or hasn't started the bot — open the bot and tap **Start**. |
| `Bad Request: chat not found` | Wrong Chat ID or the admin hasn't tapped **Start** yet. |
| `429 Too Many Requests` | Automatic retry respects Telegram's `retry_after` header. |
| Timeout / network error | Backend sets status `RETRYING`, persists to SQLite + Neon Postgres, and retries automatically on the 60s sweep (and on restart). |
