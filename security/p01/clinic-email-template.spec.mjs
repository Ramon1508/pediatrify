import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const require = createRequire(new URL('../../functions/package.json', import.meta.url));
const {invitationEmailTemplate, patientAccessEmailTemplate, passwordResetEmailTemplate} = require('./lib/clinic-email-template.js');
const link = 'https://lilcare.com.mx/setup-profile#invitation=' + 'x'.repeat(43);

test('all invitation roles preserve the existing branding and their registration action', () => {
  for (const role of ['doctor', 'assistant', 'admin']) {
    const html = invitationEmailTemplate({name: 'Invitado', inviterName: 'Operador', role, link});
    assert.ok(html.includes('Logo.jpg'));
    assert.ok(html.includes('Fondo.svg'));
    assert.ok(html.includes('Equipo Lilcare'));
    assert.ok(html.includes(`href="${link}"`));
    assert.ok(html.includes('Crear mi cuenta'));
    assert.equal((html.match(/<a /g) ?? []).length, 1);
  }
});

test('names and patient credentials are escaped without changing the access URL', () => {
  const invitation = invitationEmailTemplate({name: '<img src=x onerror=bad()>', inviterName: 'Dr. <Ejemplo> & familia', role: 'assistant', link});
  assert.ok(invitation.includes('&lt;img src=x onerror=bad()&gt;'));
  assert.ok(invitation.includes('Dr. &lt;Ejemplo&gt; &amp; familia'));
  assert.equal(invitation.includes('<img src=x'), false);
  const patient = patientAccessEmailTemplate({patientName: 'Paciente <Ejemplo>', doctorName: 'Doctor & colega',
    emails: ['family+one@example.test', 'second@example.test'], password: '<SYN&234>'});
  assert.ok(patient.includes('Paciente &lt;Ejemplo&gt;'));
  assert.ok(patient.includes('&lt;SYN&amp;234&gt;'));
  assert.ok(patient.includes('family+one@example.test'));
  assert.ok(patient.includes('second@example.test'));
  assert.ok(patient.includes('href="https://lilcare.com.mx/patient-login"'));
  assert.equal(patient.includes('<SYN&234>'), false);
  assert.equal(patient.includes('patient-login?'), false);
});

test('recovery keeps the reset code only in its escaped action URL', () => {
  const html = passwordResetEmailTemplate('https://lilcare.com.mx/reset-password?oobCode=synthetic-code&mode=resetPassword');
  assert.ok(html.includes('Logo.jpg'));
  assert.ok(html.includes('Fondo.svg'));
  assert.ok(html.includes('Restablecer mi contraseña'));
  assert.ok(html.includes('oobCode=synthetic-code&amp;mode=resetPassword'));
  assert.equal((html.match(/synthetic-code/g) ?? []).length, 1);
  assert.equal(html.includes('Crear mi cuenta'), false);
  assert.ok(html.includes('Si tú no realizaste esta solicitud'));
});
