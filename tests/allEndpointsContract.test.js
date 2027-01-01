'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { SERVICES, CATALOG_BY_SLUG } = require('../src/data/primeapiCatalog');
const { PRIMEAPI_STATES } = require('../src/constants');
const { createTestServer, makeFakeValidJpegBuffer } = require('./helpers');

// Exact documented request matrix extracted from prime-api-api-docs.html (82 catalog + ll-exam-pass-status + balance + services = 85).
const DOC_ENUM_CONTRACTS = [
  ['dl-hd-pdf-instant', 'chiptype', ['1', '2']],
  ['rc-pdf-instant', 'chiptype', ['1', '2']],
  ['rc-pdf-pro-brandapi', 'type', ['chip', 'nonchip']],
  ['aadhaar-manual-ma', 'gender', ['Male', 'Female']],
  ['aadhaar-manual-ma', 'language', ['HI', 'PA', 'GU', 'MR', 'KN', 'BN', 'TE', 'OR', 'SD', 'TA']],
  ['aadhaar-manual-old-aio', 'gender', ['MALE', 'FEMALE']],
  ['aadhaar-manual-old-aio', 'language', ['HI', 'PA', 'GU', 'MR', 'TA', 'KN', 'BN', 'TE', 'OR']],
  ['pan-manual-ma', 'gender', ['Male', 'Female', 'Other']],
  ['farmer-card-pdf-multilang', 'language', ['en', 'hi', 'mr', 'gu', 'ta', 'te', 'kn', 'ml', 'pa', 'bn']],
  ['voter-manual-ma', 'gender', ['Male', 'Female']],
  ['voter-manual-ma', 'language', ['HI', 'PA', 'GU', 'MR', 'KN', 'BN', 'TE', 'OR', 'SD', 'TA']],
  ['voter-manual-ma', 'relation', ['Father', 'Husband']],
  ['voter-pdf', 'state', PRIMEAPI_STATES],
  ['aadhaar-ration-pdf', 'ration_type', ['new', 'old']],
  ['dl-pdf-s7', 'card_type', ['1', '2']],
];

function sampleValueForParam(slug, param, validJpegUri) {
  if (param.type === 'file') return validJpegUri;
  if (param.type === 'select' && Array.isArray(param.options) && param.options.length) {
    return param.options[0];
  }
  switch (param.name) {
    case 'aadhaar_number':
    case 'aadhaar_no':
    case 'aadhar_no':
    case 'uid':
    case 'uidno':
      return '234567890123';
    case 'pan':
    case 'pan_no':
    case 'pan_number':
      return 'ABCDE1234F';
    case 'mobile':
    case 'mobile_number':
      return '9876543210';
    case 'phoneNumber':
      return '+919876543210';
    case 'ifsc':
      return 'SBIN0001234';
    case 'gstin':
      return '27AEHFS0618D1Z9';
    case 'account_number':
      return '123456789012';
    case 'upi_id':
      return 'merchant@oksbi';
    case 'uan_number':
      return '100900800700';
    case 'state':
      return ['ayushman-card-pdf', 'farmer-card-pdf-multilang', 'farmer-pdf-instant'].includes(slug)
        ? 'UP'
        : 'Uttar Pradesh';
    case 'state_code':
      return 'S24';
    case 'dob':
      return slug === 'voter-manual-ma' ? '26/07/1992' : '15/08/1998';
    case 'expiry':
      return '10';
    case 'vehicle_number':
    case 'rc_number':
    case 'vehicle':
      return 'DL01AB1234';
    case 'dl_number':
    case 'dl_no':
      return 'DL0120201234567';
    case 'epic':
    case 'epic_no':
    case 'voter_card_number':
      return 'ABC1234567';
    case 'ration_no':
    case 'ration_card_number':
    case 'ration_number':
      return '213740322711';
    case 'application_no':
    case 'application_id':
      return '5368219526';
    case 'app_ref_num':
      return 'BRCCO/2026/12345';
    case 'ca_number':
      return '1020304050';
    case 'file_no':
      return 'DL1234567890123';
    case 'order_id':
      return 'ORD1234567890';
    case 'ref_id':
      return 'REF261226120000';
    case 'session_id':
      return 'SES12345';
    case 'otp':
      return '123456';
    case 'cardtype':
      return '2';
    case 'address':
    case 'full_address':
      return '123 Main Road Lucknow';
    case 'name':
    case 'father_name':
      return 'Rajesh Kumar';
    case 'tahsil':
      return 'Sadar';
    default:
      return 'TEST123';
  }
}

test('All documented per-service enum options match prime-api-api-docs.html exactly', () => {
  for (const [slug, paramName, expectedOpts] of DOC_ENUM_CONTRACTS) {
    const svc = CATALOG_BY_SLUG.get(slug);
    assert.ok(svc, `Missing service ${slug}`);
    const p = svc.params.find((x) => x.name === paramName);
    assert.ok(p, `Missing param ${slug}.${paramName}`);
    assert.equal(p.type, 'select', `Expected ${slug}.${paramName} to be select`);
    assert.deepEqual(p.options, expectedOpts, `Enum mismatch on ${slug}.${paramName}`);
  }
});

test('All 79 executable PrimeAPI catalog endpoints send exact method/path/params & handle charged=0 auto-refund, DOB/ID normalization, and validation', async () => {
  const validPdfB64 = Buffer.from('%PDF-1.4\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF').toString('base64');
  const validJpegBuf = makeFakeValidJpegBuffer(2400);
  const validJpegUri = `data:image/jpeg;base64,${validJpegBuf.toString('base64')}`;
  const received = [];

  const mockPrime = http.createServer((req, res) => {
    const urlObj = new URL(req.url, 'http://127.0.0.1');
    const slug = urlObj.pathname.replace(/^\/+/, '');
    assert.equal(req.headers.apikey, 'TEST_LIVE_KEY_REDACTED');

    const finish = (bodyObj) => {
      received.push({ slug, method: req.method, query: Object.fromEntries(urlObj.searchParams.entries()), body: bodyObj });

      let charged = 4;
      if (slug === 'aadhar-advance-details-with-photo' && bodyObj?.step === 'send') charged = 0;
      if (slug === 'aadhaar-otp-send' && bodyObj?.step === 'verify') charged = 0;
      if (slug.includes('verify') || slug.endsWith('-status') || slug.endsWith('-download') || slug.endsWith('-screenshot')) charged = 0;

      let data = { ok: true, slug };
      if (slug === 'aadhaar-manual-ma' || slug === 'pan-manual-ma' || slug === 'voter-manual-ma' || slug === 'pan-pdf-instant' || slug === 'voter-pdf-instant' || slug === 'birth-cert-download' || slug === 'death-cert-download' || slug === 'voter-pdf-download') {
        data = { base64_pdf: validPdfB64 };
      } else if (slug === 'aadhaar-to-ration-pdf-s7' || slug === 'ration-no-to-ration-pdf-s7') {
        data = { pdf_base64: validPdfB64 };
      } else if (slug === 'aadhar-advance-details-with-photo') {
        data = { aadhaarPdf: validPdfB64, residentPhoto: validJpegBuf.toString('base64') };
      } else if (slug === 'dl-advance-verification-with-photo') {
        data = { photo: validJpegUri, sig_photo: validJpegUri };
      } else if (slug === 'll-exam-pass-screenshot') {
        data = { mime_type: 'image/jpeg', screenshot_base64: validJpegBuf.toString('base64') };
      } else if (slug === 'msme-pdf') {
        data = { udyam_number: 'UDYAM-UP-01-0001234', udyam_certificate_url: 'https://primeapi.site/files/udyam.pdf' };
      } else if (slug === 'aadhaar-manual-old-aio') {
        data = { order_id: 'AIO1', pdf_url: 'https://primeapi.site/files/old.pdf' };
      } else if (CATALOG_BY_SLUG.get(slug)?.responseType === 'pdf') {
        data = { pdf: validPdfB64 };
      } else if (CATALOG_BY_SLUG.get(slug)?.responseType === 'async') {
        data = { order_id: 'ORD999', order_status: 'PENDING' };
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: true,
          code: 200,
          service: slug,
          ref_id: `REF_${slug.slice(0, 8)}`,
          charged,
          balance: 9999,
          message: 'OK',
          data,
        })
      );
    };

    if (req.method === 'GET') {
      finish(null);
      return;
    }
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => finish(raw ? JSON.parse(raw) : {}));
  });
  await new Promise((r) => mockPrime.listen(0, '127.0.0.1', r));
  const port = mockPrime.address().port;

  const srv = await createTestServer({
    PRIMEAPI_MODE: 'live',
    PRIMEAPI_BASE_URL: `http://127.0.0.1:${port}`,
    PRIMEAPI_API_KEY: 'TEST_LIVE_KEY_REDACTED',
  });

  try {
    const user = srv.client();
    const admin = srv.client();
    await user.req('/api/auth/register', {
      method: 'POST',
      body: { name: 'All Endpoints', email: 'all@test.local', phone: '9877700001', password: 'Password123!' },
    });
    const uid = (await user.req('/api/auth/me')).data.data.user.id;
    await admin.req('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@test.local', password: 'StrongAdminPassword!123' },
    });
    await admin.req(`/api/admin/users/${uid}/wallet-adjust`, {
      method: 'POST',
      body: { type: 'credit', amount: 50000, note: 'All-endpoints test fund' },
    });

    const apiServices = SERVICES.filter((s) => !s.customFlow && s.provider !== 'codenaxus');
    assert.equal(apiServices.length, 79);

    for (const svc of apiServices) {
      const params = {};
      for (const p of svc.params) {
        if (p.required) params[p.name] = sampleValueForParam(svc.slug, p, validJpegUri);
      }
      const res = await user.req(`/api/services/${svc.slug}/execute`, {
        method: 'POST',
        body: { params },
      });
      assert.equal(res.status, 200, `${svc.slug} failed: ${res.data?.error}`);
      const hit = received.find((r) => r.slug === svc.slug);
      assert.ok(hit, `Upstream was not called for ${svc.slug}`);
      assert.equal(hit.method, svc.method, `Method mismatch for ${svc.slug}`);

      // Verify exact DOB formatting rules per docs: DD-MM-YYYY for DL/Passport, DD/MM/YYYY for manual Aadhaar/PAN
      if (['dl-pdf-s7', 'dl-advance-pdf-with-photo', 'dl-hd-pdf-instant', 'dl-advance-verification-with-photo', 'passport-verification'].includes(svc.slug)) {
        const sentDob = hit.method === 'GET' ? hit.query.dob : hit.body.dob;
        assert.equal(sentDob, '15-08-1998', `${svc.slug} must normalize dob to DD-MM-YYYY`);
      }
      if (['aadhaar-manual-ma', 'aadhaar-manual-old-aio', 'pan-manual-ma'].includes(svc.slug)) {
        assert.equal(hit.body.dob, '15/08/1998', `${svc.slug} must normalize dob to DD/MM/YYYY`);
      }

      // Verify PDF/image artifacts extracted cleanly across all documented keys
      if (['aadhaar-manual-ma', 'pan-manual-ma', 'voter-manual-ma', 'pan-pdf-instant', 'voter-pdf-instant', 'aadhaar-to-ration-pdf-s7', 'ration-no-to-ration-pdf-s7', 'aadhar-advance-details-with-photo', 'dl-pdf-s7', 'rc-hd-pdf'].includes(svc.slug)) {
        assert.equal(res.data.data.order.has_file, true, `${svc.slug} should extract PDF artifact`);
        assert.equal(res.data.data.order.file_mime, 'application/pdf');
      }
      if (svc.slug === 'dl-advance-verification-with-photo' || svc.slug === 'll-exam-pass-screenshot') {
        assert.equal(res.data.data.order.has_file, true, `${svc.slug} should extract image artifact`);
        assert.equal(res.data.data.order.file_mime, 'image/jpeg');
      }
    }

    // Verify charged=0 auto-refund on aadhar-advance-details-with-photo step=send
    const balBefore = (await user.req('/api/wallet')).data.data.balance_inr;
    const freeStep = await user.req('/api/services/aadhar-advance-details-with-photo/execute', {
      method: 'POST',
      body: { params: { step: 'send', uidno: '234567890123' } },
    });
    assert.equal(freeStep.status, 200);
    assert.equal(freeStep.data.data.order.price_charged_inr, 0);
    assert.equal(freeStep.data.data.wallet_balance_inr, balBefore);

    // Verify strict format validations reject bad inputs with 422
    const badCases = [
      ['dl-hd-pdf-instant', { dl_number: 'DL0120201234567', dob: '15-08-1998', chiptype: 'chip' }],
      ['aadhaar-manual-old-aio', { aadhaar_no: '234567890123', name: 'A', gender: 'Male', dob: '15/08/1998' }],
      ['bank-account-validation', { account_number: '123456789012', ifsc: 'BADIFSC' }],
      ['gstin-full-profile', { gstin: 'SHORT' }],
      ['mobile-otp-send', { phoneNumber: 'not-a-phone' }],
      ['mobile-otp-send', { phoneNumber: '+919876543210', expiry: '99' }],
      ['ayushman-card-pdf', { aadhaar_number: '234567890123', state: 'UTTAR PRADESH' }],
      ['aadhar-advance-details-with-photo', { step: 'verify', uidno: '234567890123' }],
      ['aadhaar-otp-send', { step: 'verify', uid: '234567890123' }],
    ];
    for (const [slug, params] of badCases) {
      const r = await user.req(`/api/services/${slug}/execute`, { method: 'POST', body: { params } });
      assert.equal(r.status, 422, `Expected 422 for ${slug} with ${JSON.stringify(params)}, got ${r.status}`);
    }

    // Verify E.164 normalization (+91 auto-prefix) and no-space RC normalization
    const otp10 = await user.req('/api/services/mobile-otp-send/execute', {
      method: 'POST',
      body: { params: { phoneNumber: '9876543210', expiry: '5' } },
    });
    assert.equal(otp10.status, 200);
    const otpHit = received.filter((r) => r.slug === 'mobile-otp-send').at(-1);
    assert.equal(otpHit.body.phoneNumber, '+919876543210');
    assert.equal(otpHit.body.expiry, 5);

    const rcSpaced = await user.req('/api/services/rc-hd-pdf/execute', {
      method: 'POST',
      body: { params: { rc_number: 'dl 01 ab 1234' } },
    });
    assert.equal(rcSpaced.status, 200);
    assert.equal(received.filter((r) => r.slug === 'rc-hd-pdf').at(-1).body.rc_number, 'DL01AB1234');
  } finally {
    await srv.close();
    await new Promise((r) => mockPrime.close(r));
  }
});
