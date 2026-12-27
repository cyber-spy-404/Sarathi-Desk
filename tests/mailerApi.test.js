'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createMailer } = require('../src/services/mailer');

test('HTTPS Email API transports (Resend & Brevo) send sanitized JSON with base64 CSV attachments and never leak keys', async () => {
  const origFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    if (url.includes('fail')) return new Response('unauthorized', { status: 401 });
    return new Response(JSON.stringify({ id: 'msg_1' }), { status: 200 });
  };

  try {
    // 1. Resend priority + CSV attachment + CRLF stripping
    const resendMailer = createMailer({
      isProd: true,
      resendApiKey: 're_test_secret_key_123',
      brevoApiKey: 'xkeysib_should_not_be_used',
      smtp: { host: 'smtp.gmail.com', port: 587, from: 'SarathiDesk <noreply@example.com>' },
    });
    assert.equal(resendMailer.enabled, true);
    assert.equal(resendMailer.provider, 'resend');
    const r1 = await resendMailer.sendMail({
      to: 'admin@example.com, bad\r\ncc@evil.test, second@example.com',
      subject: 'Hello\r\nBcc:evil@test',
      text: 'plain',
      html: '<p>hi</p>',
      attachments: [
        { filename: '../manual-ll.csv', content: Buffer.from('a,b\n1,2\n', 'utf8') },
        { filename: 'malware.exe', content: Buffer.from('MZ', 'utf8') },
      ],
    });
    assert.equal(r1.ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.resend.com/emails');
    assert.equal(calls[0].init.redirect, 'error');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer re_test_secret_key_123');
    assert.deepEqual(calls[0].body.to, ['admin@example.com', 'second@example.com']);
    assert.equal(/[\r\n]/.test(calls[0].body.subject), false);
    assert.equal(calls[0].body.attachments.length, 1);
    assert.equal(calls[0].body.attachments[0].filename, '_manual-ll.csv');
    assert.equal(calls[0].body.attachments[0].content, Buffer.from('a,b\n1,2\n', 'utf8').toString('base64'));

    // 2. Brevo transport
    const brevoMailer = createMailer({
      isProd: true,
      brevoApiKey: 'xkeysib_test_secret_456',
      smtp: { from: 'SarathiDesk <noreply@example.com>' },
    });
    assert.equal(brevoMailer.enabled, true);
    assert.equal(brevoMailer.provider, 'brevo');
    const r2 = await brevoMailer.sendMail({
      to: 'owner@example.com',
      subject: 'Manual Order',
      text: 'details',
      html: '<p>details</p>',
      attachments: [{ filename: 'manual-ll-exam-orders.csv', content: Buffer.from('h1,h2\n', 'utf8') }],
    });
    assert.equal(r2.ok, true);
    assert.equal(calls[1].url, 'https://api.brevo.com/v3/smtp/email');
    assert.equal(calls[1].init.redirect, 'error');
    assert.equal(calls[1].init.headers['api-key'], 'xkeysib_test_secret_456');
    assert.deepEqual(calls[1].body.sender, { name: 'SarathiDesk', email: 'noreply@example.com' });
    assert.deepEqual(calls[1].body.to, [{ email: 'owner@example.com' }]);
    assert.equal(calls[1].body.attachment[0].name, 'manual-ll-exam-orders.csv');

    // 3. Error response never leaks API key
    global.fetch = async () => new Response('bad key re_test_secret_key_123', { status: 403 });
    const rErr = await resendMailer.sendMail({ to: 'a@example.com', subject: 'Test', text: 'x' });
    assert.equal(rErr.ok, false);
    assert.equal(rErr.error, 'Resend HTTP 403');
    assert.equal(rErr.error.includes('re_test_secret_key_123'), false);

    // 4. Fallback to SMTP / none
    assert.equal(
      createMailer({ isProd: true, smtp: { host: 'smtp.gmail.com', port: 587, from: 'a@example.com' } }).provider,
      'smtp'
    );
    assert.equal(createMailer({ isProd: true, smtp: {} }).provider, 'none');
  } finally {
    global.fetch = origFetch;
  }
});
