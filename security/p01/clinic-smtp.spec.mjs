import {afterEach, beforeEach, mock, test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const require = createRequire(new URL('../../functions/package.json', import.meta.url));
const nodemailer = require('nodemailer');
const {environments} = require('./lib/environments/environment-functions.js');
const {sendClinicSmtp} = require('./lib/clinic-mail.js');
const originalTransport = nodemailer.createTransport.bind(nodemailer);
const originalSmtp = environments.smtp;
const originalFrom = process.env.CLINIC_MAIL_FROM;
let composed;

beforeEach(() => {
  process.env.CLINIC_MAIL_FROM = 'no-reply@example.test';
  environments.smtp = {host: 'smtp.example.test', port: 465, secure: true,
    auth: {user: 'synthetic-consumer-key-not-an-email', pass: 'synthetic-secret'}};
  // Use the real MIME/envelope composer; no socket, production credentials or email delivery.
  mock.method(nodemailer, 'createTransport', () => ({
    async sendMail(message) {
      composed = await originalTransport({streamTransport: true, buffer: true}).sendMail(message);
      return {...composed, accepted: [].concat(composed.envelope.to), rejected: []};
    },
  }));
  composed = undefined;
});

afterEach(() => {
  mock.restoreAll();
  environments.smtp = originalSmtp;
  if (originalFrom === undefined) delete process.env.CLINIC_MAIL_FROM;
  else process.env.CLINIC_MAIL_FROM = originalFrom;
});

test('consumer-key SMTP authentication produces a valid independent envelope sender for every mail type', async () => {
  for (const subject of ['Invitación doctor', 'Invitación asistente', 'Acceso paciente', 'Recuperación de acceso']) {
    await sendClinicSmtp({to: 'recipient@example.test', subject, html: '<p>Synthetic message</p>'});
    assert.equal(composed.envelope.from, 'no-reply@example.test');
    assert.deepEqual([].concat(composed.envelope.to), ['recipient@example.test']);
    assert.match(composed.message.toString(), /From:.*no-reply@example\.test/);
    assert.equal(composed.message.toString().includes(environments.smtp.auth.user), false);
  }
});

test('missing or malformed sender configuration fails before any SMTP attempt', async () => {
  for (const value of ['', 'consumer-key', 'bad@@example.test', 'valid@example.test\r\nBcc: other@example.test']) {
    process.env.CLINIC_MAIL_FROM = value;
    await assert.rejects(sendClinicSmtp({to: 'recipient@example.test', subject: 'Synthetic', html: '<p>Test</p>'}),
      {code: 'failed-precondition'});
    assert.equal(composed, undefined);
  }
});
