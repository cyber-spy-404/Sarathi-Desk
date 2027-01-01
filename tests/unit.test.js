'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  hashPassword,
  verifyPassword,
  encryptText,
  decryptText,
  signEnvelope,
  verifyEnvelope,
} = require('../src/crypto');
const {
  validateRegisterInput,
  validateLoginInput,
  parseAndValidateDob,
  validateLlOrderInput,
  validatePhotoDataUri,
  validateUtr,
  validateTopupAmount,
  validateSettingsInput,
} = require('../src/validators');
const { buildUpiPaymentUri, generateQrSvgDataUrl, signQrLoginToken, verifyQrLoginToken } = require('../src/qr');
const { isPrimeApiSuccess } = require('../src/primeapi');
const { verifyPayflowWebhookSignature, sanitizePayflowPayUrl } = require('../src/payflow');
const { sanitizeMetadata } = require('../src/services/audit');
const { PRIMEAPI_STATES } = require('../src/constants');
const { makeFakeValidJpegBuffer } = require('./helpers');

test('scrypt password hashing verifies valid passwords and rejects wrong ones', () => {
  const hash = hashPassword('MySecurePass!99');
  assert.ok(hash.startsWith('scrypt$'));
  assert.equal(verifyPassword('MySecurePass!99', hash), true);
  assert.equal(verifyPassword('WrongPassword', hash), false);
  assert.equal(verifyPassword('', hash), false);
});

test('AES-256-GCM encryption round-trips and detects tampering', () => {
  const secret = 'test-encryption-key-material';
  const enc = encryptText('AB12CD', secret);
  assert.ok(!enc.includes('AB12CD'));
  assert.equal(decryptText(enc, secret), 'AB12CD');
  assert.equal(decryptText(enc, 'wrong-key'), null);
  const tampered = enc.slice(0, -2) + 'zz';
  assert.equal(decryptText(tampered, secret), null);
});

test('HMAC envelope and QR login token enforce signature and expiration', () => {
  const secret = 'qr-secret-key';
  const nowSec = Math.floor(Date.now() / 1000);
  const token = signQrLoginToken({ challengeId: 'cid1', nonce: 'n1', expUnixSec: nowSec + 60 }, secret);
  assert.equal(verifyQrLoginToken(token, secret, nowSec).ok, true);
  assert.equal(verifyQrLoginToken(token, 'other-secret', nowSec).ok, false);
  assert.equal(verifyQrLoginToken(token, secret, nowSec + 61).ok, false);

  const env = signEnvelope({ foo: 'bar' }, secret);
  assert.deepEqual(verifyEnvelope(env, secret), { foo: 'bar' });
  assert.equal(verifyEnvelope(`${env}.extra`, secret), null);
});

test('DOB validator handles DD/MM/YYYY, DDMMYYYY, invalid calendar dates, and age >= 16', () => {
  const refDate = new Date('2026-12-22T06:00:00Z');
  assert.deepEqual(parseAndValidateDob('15/08/1998', refDate), { ok: true, value: '15/08/1998' });
  assert.deepEqual(parseAndValidateDob('05032004', refDate), { ok: true, value: '05/03/2004' });
  assert.deepEqual(parseAndValidateDob('05-03-2004', refDate), { ok: true, value: '05/03/2004' });
  assert.equal(parseAndValidateDob('31/02/2000', refDate).ok, false);
  assert.equal(parseAndValidateDob('01/01/2015', refDate).ok, false); // age 11 < 16
  assert.equal(parseAndValidateDob('22/12/2010', refDate).ok, true); // exactly 16 on IST date
});

test('Photo validator rejects spoofed MIME magic bytes and accepts valid JPEG buffer', () => {
  const fakePayload = Buffer.alloc(2500, 0x41); // 'AAAA...' pretending to be JPEG
  const spoofedUri = `data:image/jpeg;base64,${fakePayload.toString('base64')}`;
  assert.equal(validatePhotoDataUri(spoofedUri).ok, false);

  const svgUri = `data:image/svg+xml;base64,${Buffer.from('<svg></svg>').toString('base64')}`;
  assert.equal(validatePhotoDataUri(svgUri).ok, false);

  const goodJpeg = makeFakeValidJpegBuffer(2500);
  const goodUri = `data:image/jpeg;base64,${goodJpeg.toString('base64')}`;
  const res = validatePhotoDataUri(goodUri);
  assert.equal(res.ok, true);
  assert.equal(res.value.ext, '.jpg');
});

test('LL order input validates all 33 exact PrimeAPI states, password length, and app ID', () => {
  assert.equal(PRIMEAPI_STATES.length, 33);
  assert.ok(PRIMEAPI_STATES.includes('Uttar Pradesh'));
  assert.ok(!PRIMEAPI_STATES.includes('Uttar'));

  const okRes = validateLlOrderInput({
    application_id: '5368 2195 26',
    dob: '15081998',
    password: 'ab 12 cd',
    state: 'Uttar Pradesh',
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.value.applicationId, '5368219526');
  assert.equal(okRes.value.dob, '15/08/1998');
  assert.equal(okRes.value.llPassword, 'AB12CD');

  assert.equal(
    validateLlOrderInput({
      application_id: '8003527', // 7-digit MP app number allowed
      dob: '27/06/2006',
      password: '4HG4DR',
      state: 'Madhya Pradesh',
    }).ok,
    true
  );
  assert.equal(
    validateLlOrderInput({
      application_id: '123456', // 6-digit min allowed
      dob: '15/08/1998',
      password: 'AB12CD',
      state: 'Uttar Pradesh',
    }).ok,
    true
  );
  assert.equal(
    validateLlOrderInput({
      application_id: '123456789012', // 12-digit max allowed
      dob: '15/08/1998',
      password: 'AB12CD',
      state: 'Uttar Pradesh',
    }).ok,
    true
  );
  assert.equal(
    validateLlOrderInput({
      application_id: '12345', // 5-digit rejected
      dob: '15/08/1998',
      password: 'AB12CD',
      state: 'Uttar Pradesh',
    }).ok,
    false
  );
  assert.equal(
    validateLlOrderInput({
      application_id: '1234567890123', // 13-digit rejected
      dob: '15/08/1998',
      password: 'AB12CD',
      state: 'Uttar Pradesh',
    }).ok,
    false
  );
  assert.equal(
    validateLlOrderInput({
      application_id: '5368219526',
      dob: '15/08/1998',
      password: 'AB12CD',
      state: 'Uttar', // truncated rejected!
    }).ok,
    false
  );
});

test('UPI URI builder produces fixed 2-decimal INR deep link with %20 spaces', () => {
  const uri = buildUpiPaymentUri({
    upiId: 'merchant@okaxis',
    payeeName: 'SarathiDesk Services',
    amountInr: 100,
    txnRef: 'LL261222AABBCC',
    note: 'LL Exam LL261222AABBCC',
  });
  assert.ok(uri.startsWith('upi://pay?'));
  assert.ok(uri.includes('pa=merchant%40okaxis'));
  assert.ok(uri.includes('am=100.00'));
  assert.ok(uri.includes('cu=INR'));
  assert.ok(uri.includes('tr=LL261222AABBCC'));
  assert.ok(uri.includes('SarathiDesk%20Services'));
  assert.ok(!uri.includes('+'));
});

test('UTR & settings validators enforce expected formats', () => {
  assert.deepEqual(validateUtr('4356 7890 1234'), { ok: true, value: '435678901234' });
  assert.equal(validateUtr('12345').ok, false);
  assert.equal(validateSettingsInput({ ll_exam_price_inr: 100, upi_id: 'shop@ybl' }).ok, true);
  assert.equal(validateSettingsInput({ upi_id: 'not-a-upi' }).ok, false);
  assert.equal(validateSettingsInput({ ll_exam_price_inr: -5 }).ok, false);
});

test('PrimeAPI response status parser accepts documented polymorphic success values', () => {
  assert.equal(isPrimeApiSuccess(true, { status: true }), true);
  assert.equal(isPrimeApiSuccess(true, { status: 'success' }), true);
  assert.equal(isPrimeApiSuccess(true, { status: '200' }), true);
  assert.equal(isPrimeApiSuccess(true, { status: 200 }), true);
  assert.equal(isPrimeApiSuccess(true, { status: 'PENDING' }), true);
  assert.equal(isPrimeApiSuccess(true, { status: true, code: 202 }), false);
  assert.equal(isPrimeApiSuccess(true, { status: false, code: 202 }), false);
  assert.equal(isPrimeApiSuccess(true, { status: false }), false);
  assert.equal(isPrimeApiSuccess(false, { status: 'PENDING' }), false);
  assert.equal(isPrimeApiSuccess(true, { status: 'error' }), false);
});

test('Audit metadata sanitizer recursively redacts secrets and passwords', () => {
  const cleaned = sanitizeMetadata({
    orderCode: 'LL123',
    ll_password: 'AB12CD',
    nested: { apiKey: 'secret-key', csrf_token: 'tok', note: 'ok' },
  });
  assert.equal(cleaned.orderCode, 'LL123');
  assert.equal(cleaned.ll_password, '[REDACTED]');
  assert.equal(cleaned.nested.apiKey, '[REDACTED]');
  assert.equal(cleaned.nested.csrf_token, '[REDACTED]');
  assert.equal(cleaned.nested.note, 'ok');
});

test('Vector SVG QR generator emits crisp base64 SVG data URI', async () => {
  const uri = await generateQrSvgDataUrl('https://example.local/qr-approve?token=abc', { width: 220 });
  assert.ok(uri.startsWith('data:image/svg+xml;base64,'));
  const decoded = Buffer.from(uri.split(',')[1], 'base64').toString('utf8');
  assert.ok(decoded.includes('<svg'));
});

test('Wallet top-up validator enforces minimum ₹500 and maximum ₹1,00,000', () => {
  assert.equal(validateTopupAmount(499.99, 500).ok, false);
  assert.equal(validateTopupAmount(0, 500).ok, false);
  assert.equal(validateTopupAmount(-100, 500).ok, false);
  assert.equal(validateTopupAmount('abc', 500).ok, false);
  assert.equal(validateTopupAmount(100001, 500).ok, false);
  assert.deepEqual(validateTopupAmount(500, 500), { ok: true, value: 500 });
  assert.deepEqual(validateTopupAmount(1250.5, 500), { ok: true, value: 1250.5 });
});

test('PayFlow webhook HMAC-SHA256 verifier and pay_url sanitizer block spoofing', () => {
  const crypto = require('node:crypto');
  const raw = Buffer.from(JSON.stringify({ event: 'order.paid', order: { order_no: 'ORD123', amount: '500.00' } }));
  const secret = 'whsec_test_secret_123';
  const goodSig = crypto.createHmac('sha256', secret).update(raw).digest('hex');

  assert.equal(verifyPayflowWebhookSignature(raw, goodSig, secret), true);
  assert.equal(verifyPayflowWebhookSignature(raw, `sha256=${goodSig}`, secret), true);
  assert.equal(verifyPayflowWebhookSignature(raw, goodSig, 'wrong_secret'), false);
  assert.equal(verifyPayflowWebhookSignature(Buffer.from('{}'), goodSig, secret), false);

  assert.equal(sanitizePayflowPayUrl('/pay/ORD123', 'http://127.0.0.1:8001'), 'http://127.0.0.1:8001/pay/ORD123');
  assert.equal(sanitizePayflowPayUrl('https://pay.example.com/pay/ORD123', 'https://pay.example.com'), 'https://pay.example.com/pay/ORD123');
  assert.equal(sanitizePayflowPayUrl('https://pay.example.com/pay/ORD123', 'http://127.0.0.1:8001'), null);
  assert.equal(sanitizePayflowPayUrl('javascript:alert(1)', 'http://127.0.0.1:8001'), null);
  assert.equal(sanitizePayflowPayUrl('//evil.example/pay', 'http://127.0.0.1:8001'), null);
});

test('Register validator checks state allowlist, city format, and confirm_password match (backwards-compatible when omitted)', () => {
  const okFull = validateRegisterInput({
    name: 'Aarav Sharma',
    email: 'aarav@example.com',
    phone: '9876543210',
    state: 'West Bengal',
    city: 'Kolkata',
    password: 'StrongPassword!1',
    confirm_password: 'StrongPassword!1',
  });
  assert.equal(okFull.ok, true);
  assert.equal(okFull.value.state, 'West Bengal');
  assert.equal(okFull.value.city, 'Kolkata');

  assert.equal(
    validateRegisterInput({
      name: 'Aarav Sharma',
      email: 'aarav@example.com',
      phone: '9876543210',
      state: 'Atlantis',
      city: 'Kolkata',
      password: 'StrongPassword!1',
      confirm_password: 'StrongPassword!1',
    }).field,
    'state'
  );
  assert.equal(
    validateRegisterInput({
      name: 'Aarav Sharma',
      email: 'aarav@example.com',
      phone: '9876543210',
      state: 'West Bengal',
      city: '<script>alert(1)</script>',
      password: 'StrongPassword!1',
      confirm_password: 'StrongPassword!1',
    }).field,
    'city'
  );
  assert.equal(
    validateRegisterInput({
      name: 'Aarav Sharma',
      email: 'aarav@example.com',
      phone: '9876543210',
      state: 'West Bengal',
      city: 'Kolkata',
      password: 'StrongPassword!1',
      confirm_password: 'DifferentPassword!2',
    }).field,
    'confirm_password'
  );
  const okLegacy = validateRegisterInput({
    name: 'Aarav Sharma',
    email: 'aarav@example.com',
    phone: '9876543210',
    password: 'StrongPassword!1',
  });
  assert.equal(okLegacy.ok, true);
  assert.equal(okLegacy.value.state, null);
  assert.equal(okLegacy.value.city, null);

  // Strict max-length bounds resist oversized payloads / scrypt DoS.
  assert.equal(validateRegisterInput({ name: 'A'.repeat(81), email: 'a@b.co', phone: '9876543210', password: 'Password1!' }).field, 'name');
  assert.equal(validateRegisterInput({ name: 'Aarav', email: `${'a'.repeat(156)}@b.co`, phone: '9876543210', password: 'Password1!' }).field, 'email');
  assert.equal(validateRegisterInput({ name: 'Aarav', email: 'a@b.co', phone: '9'.repeat(17), password: 'Password1!' }).field, 'phone');
  assert.equal(validateRegisterInput({ name: 'Aarav', email: 'a@b.co', phone: '9876543210', city: 'C'.repeat(81), password: 'Password1!' }).field, 'city');
  assert.equal(validateRegisterInput({ name: 'Aarav', email: 'a@b.co', phone: '9876543210', password: 'P'.repeat(129) }).field, 'password');
  assert.equal(validateLoginInput({ identifier: `${'a'.repeat(160)}@b.co`, password: 'Password1!' }).field, 'identifier');
  assert.equal(validateLoginInput({ identifier: 'a@b.co', password: 'P'.repeat(129) }).field, 'password');
});
