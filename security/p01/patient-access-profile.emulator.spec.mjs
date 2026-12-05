import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createPatientProfileFixture} from './patient-profile-save-fixture.cjs';

// This suite must never resolve credentials or data from an actual Firebase project.
if (process.env.FIRESTORE_EMULATOR_HOST !== '127.0.0.1:8187' || process.env.GCLOUD_PROJECT !== 'demo-lilcare-p01') {
  throw Error('Only the local synthetic emulator is allowed.');
}

test('previous UUID registration reproduces access FAILED_PRECONDITION and profile PERMISSION_DENIED for the owner Doctor', async t => {
  const fixture=await createPatientProfileFixture(false,{legacy:true});
  t.after(()=>fixture.dispose());
  assert.match(fixture.patient.id,/^[a-f0-9-]{36}$/);
  const before=await fixture.read();
  await assert.rejects(fixture.access(),{
    code:'failed-precondition',message:'El acceso del paciente requiere configuración del servidor.',
  });
  await assert.rejects(fixture.save({operation:'patient.update',operationId:'complete-profile',entityId:fixture.patient.id,
    data:{name:'Actualizado',profileComplete:true}}),{
    code:'permission-denied',message:'Tu cuenta no puede realizar esta operación.',
  });
  assert.equal(await fixture.directory(),undefined);
  assert.deepEqual(await fixture.read(),before);
});

test('protected registration supports access retrieval, profile persistence and the assistant directory with the same password', async t => {
  const fixture=await createPatientProfileFixture();
  t.after(()=>fixture.dispose());
  assert.match(fixture.patient.id,/^patient-[a-f0-9]{40}$/);
  const before=await fixture.access();
  assert.equal(typeof before.password,'string');
  assert.equal(before.password.length,6);
  await fixture.save({operation:'patient.update',operationId:'complete-profile',entityId:fixture.patient.id,
    data:{name:'Actualizado',profileComplete:true}});
  assert.equal((await fixture.read()).name,'Actualizado');
  assert.equal((await fixture.directory()).profileComplete,true);
  assert.equal((await fixture.access()).password,before.password);
});

test('missing or changed encryption keys can produce the same access error without missing credentials or changing stored access', async t => {
  const fixture=await createPatientProfileFixture();
  t.after(()=>fixture.dispose());
  const before=await fixture.access();
  for (const key of ['',randomBytes(32).toString('hex')]) {
    await assert.rejects(fixture.access(key),{
      code:'failed-precondition',message:'El acceso del paciente requiere configuración del servidor.',
    });
  }
  assert.deepEqual(await fixture.access(),before);
  assert.equal((await fixture.read()).profileComplete,false);
});

test('primary and secondary guardian emails accept the child password and allow concurrent parent sessions through the full portal contract', async t => {
  const fixture=await createPatientProfileFixture();
  t.after(()=>fixture.dispose());
  const sibling=await fixture.addSibling();
  const access=await fixture.access();
  const first=await fixture.login(access.password,fixture.patient.email);
  const second=await fixture.login(sibling.access.password,fixture.patient.email);
  const otherParent=await fixture.login(access.password,fixture.patient.secondaryEmail);
  const normalized=await fixture.login(access.password,'  '+fixture.patient.email.toUpperCase()+'  ');
  assert.equal(new Set([first.token,second.token,otherParent.token,normalized.token]).size,4);
  const expected=[fixture.patient.id,sibling.patient.id].sort();
  for(const login of [first,second,normalized]){
    const session=await fixture.portal(login.token);
    assert.equal(session.principal.role,'patient');
    assert.equal(session.session.type,'patient');
    assert.equal(session.session.loginEmail,fixture.patient.email);
    const family=await fixture.portal(login.token,'family');
    assert.deepEqual(family.patients.map(child=>child.id).sort(),expected);
  }
  assert.equal((await fixture.portal(otherParent.token)).session.loginEmail,fixture.patient.secondaryEmail);
  assert.deepEqual((await fixture.portal(otherParent.token,'family')).patients.map(child=>child.id),[fixture.patient.id]);
  await fixture.portal(second.token,'touch',{close:true});
  await assert.rejects(fixture.portal(second.token),{code:'permission-denied'});
  assert.equal((await fixture.portal(first.token)).principal.active,true);
  assert.equal((await fixture.portal(otherParent.token)).principal.active,true);
});
