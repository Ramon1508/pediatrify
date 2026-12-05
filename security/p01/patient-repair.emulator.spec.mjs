import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createPatientProfileFixture} from './patient-profile-save-fixture.cjs';
import {preparePatientRepair,applyPatientRepair} from './patient-repair-policy.mjs';

const require=createRequire(new URL('../../functions/package.json',import.meta.url));
const {Timestamp}=require('firebase-admin/firestore');
const {patientPasswordFingerprint}=require('./lib/patient-credentials.js');
async function setup(t){
  const fixture=await createPatientProfileFixture(false,{legacy:true});
  t.after(()=>fixture.dispose());
  const plan=await preparePatientRepair(fixture.operator.db,{project:'demo-lilcare-p01',database:'(default)',patientId:fixture.patient.id});
  return {fixture,db:fixture.operator.db,plan:{...plan,approved:true}};
}
async function expectUnchanged(fixture,before){
  assert.deepEqual(await fixture.read(),before);
  for(const collection of ['patientCredentials','patientDirectory','patientPortal','patientSessionStatus']){
    assert.equal((await fixture.operator.db.doc(collection+'/'+fixture.patient.id).get()).exists,false,collection);
  }
}

if(process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8187'||process.env.GCLOUD_PROJECT!=='demo-lilcare-p01'){
  throw Error('Only the local synthetic emulator is allowed.');
}

test('a previously registered patient can view the same password, log in, renew access and save its profile',async t=>{
  const fixture=await createPatientProfileFixture(false,{legacy:true});
  t.after(()=>fixture.dispose());
  const oldPassword=fixture.patient.otpPassword;
  const plan=await preparePatientRepair(fixture.operator.db,{project:'demo-lilcare-p01',database:'(default)',patientId:fixture.patient.id});
  await applyPatientRepair(fixture.operator.db,{...plan,approved:true},fixture.operator);
  const access=await fixture.access();
  assert.equal(access.password,oldPassword);
  assert.equal((await fixture.login(oldPassword)).patient.id,fixture.patient.id);
  const renewed=await fixture.renew(access);
  assert.notEqual(renewed.password,oldPassword);
  await assert.rejects(fixture.login(oldPassword),{code:'unauthenticated'});
  assert.equal((await fixture.login(renewed.password)).patient.id,fixture.patient.id);
  await fixture.save({operation:'patient.update',operationId:'complete-profile',entityId:fixture.patient.id,
    data:{name:'Actualizado',profileComplete:true}});
  const stored=await fixture.read();
  assert.equal(stored.id,fixture.patient.id);
  assert.equal(stored.doctorId,fixture.patient.doctorId);
  assert.equal(stored.name,'Actualizado');
  assert.deepEqual(stored.vaccinationRecord,fixture.patient.vaccinationRecord);
  assert.equal(stored.legacyMedicalNote,fixture.patient.legacyMedicalNote);
  assert.equal((await fixture.directory()).profileComplete,true);
});

test('repair preserves profile data and the password, creates minimum projections and removes only plaintext access',async t=>{
  const {fixture,db,plan}=await setup(t);
  const {otpPassword,...before}=await fixture.read();
  assert.equal(JSON.stringify(plan).includes(otpPassword),false);
  assert.deepEqual(await applyPatientRepair(db,plan,fixture.operator),{repaired:true,alreadyApplied:false});
  assert.deepEqual(await fixture.read(),before);
  const credential=(await db.doc('patientCredentials/'+fixture.patient.id).get()).data();
  const status=(await db.doc('patientSessionStatus/'+fixture.patient.id).get()).data();
  assert.equal(status.active,true);
  assert.equal(status.credentialEpoch,credential.credentialEpoch);
  assert.equal((await fixture.access()).password,otpPassword);
  const directory=await fixture.directory();
  const portal=(await db.doc('patientPortal/'+fixture.patient.id).get()).data();
  for(const projection of [directory,portal])for(const field of ['otpPassword','encryptedPassword','vaccinationRecord','legacyMedicalNote','bloodType']){
    assert.equal(field in projection,false,field);
  }
  assert.equal(directory.profileComplete,false);
});

test('repair is idempotent under parallel retry and does not undo a later password renewal',async t=>{
  const {fixture,db,plan}=await setup(t);
  const results=await Promise.all([applyPatientRepair(db,plan,fixture.operator),applyPatientRepair(db,plan,fixture.operator)]);
  assert.equal(results.filter(result=>!result.alreadyApplied).length,1);
  const renewed=await fixture.renew(await fixture.access());
  assert.deepEqual(await applyPatientRepair(db,plan,fixture.operator),{repaired:true,alreadyApplied:true});
  assert.equal((await fixture.access()).password,renewed.password);
  assert.equal((await db.collection('auditLog').where('entityId','==',fixture.patient.id).get()).size,2);
  assert.equal((await db.collection('patientPasswordReservations').where('patientId','==',fixture.patient.id).get()).size,1);
});

for(const scenario of ['unapproved','wrong-doctor','profile-changed','deletion','revoked-doctor','protected-state','invalid-password','reservation-conflict','invalid-key']){
  test('repair refuses '+scenario+' without partial patient writes',async t=>{
    const {fixture,db,plan}=await setup(t);
    const patientRef=db.doc('patients/'+fixture.patient.id);
    let candidate=plan,security=fixture.operator;
    if(scenario==='unapproved')candidate={...plan,approved:false};
    if(scenario==='wrong-doctor')candidate={...plan,doctorId:'different-doctor'};
    if(scenario==='profile-changed')await patientRef.update({name:'Cambio concurrente'});
    if(scenario==='deletion')await db.doc('patientDeletionJobs/'+fixture.patient.id).set({blocked:true});
    if(scenario==='revoked-doctor')await db.doc('securityPrincipals/'+fixture.principal.authUid).update({active:false});
    if(scenario==='protected-state')await db.doc('patientSessionStatus/'+fixture.patient.id).set({active:false});
    if(scenario==='invalid-password'){
      await patientRef.update({otpPassword:'invalid'});
      const fresh=await preparePatientRepair(db,{project:'demo-lilcare-p01',database:'(default)',patientId:fixture.patient.id});
      candidate={...fresh,approved:true};
    }
    if(scenario==='reservation-conflict'){
      const id=patientPasswordFingerprint(fixture.patient.otpPassword,fixture.operator.uniquenessSecret);
      await db.doc('patientPasswordReservations/'+id).set({patientId:'different-patient',doctorId:'different-doctor'});
    }
    if(scenario==='invalid-key')security={...security,encryptionSecret:'invalid'};
    const before=await fixture.read();
    await assert.rejects(applyPatientRepair(db,candidate,security));
    assert.deepEqual(await fixture.read(),before);
    assert.equal((await db.doc('patientCredentials/'+fixture.patient.id).get()).exists,false);
    assert.equal((await db.doc('patientDirectory/'+fixture.patient.id).get()).exists,false);
    assert.equal((await db.doc('patientPortal/'+fixture.patient.id).get()).exists,false);
    assert.equal((await db.doc('patientRepairOperations/'+plan.repairId).get()).exists,false);
  });
}

test('an actual failed Firestore commit rolls back all repair documents and permits the same plan retry',async t=>{
  const {fixture,db,plan}=await setup(t);
  const before=await fixture.read();
  const failing={projectId:db.projectId,doc:path=>db.doc(path),collection:path=>db.collection(path),
    runTransaction:work=>db.runTransaction(tx=>work(new Proxy(tx,{get(target,key){
      if(key==='update')return (ref,data)=>target.update(ref,data,{lastUpdateTime:Timestamp.fromMillis(1)});
      const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
    }})))};
  await assert.rejects(applyPatientRepair(failing,plan,fixture.operator),{code:9});
  await expectUnchanged(fixture,before);
  await applyPatientRepair(db,plan,fixture.operator);
  assert.equal((await fixture.access()).password,before.otpPassword);
});

test('a source edit while preparing the verifier is rejected in the final transaction without losing the edit',async t=>{
  const {fixture,db,plan}=await setup(t);
  const run=db.runTransaction.bind(db);
  let calls=0;
  db.runTransaction=async work=>{
    if(++calls===2)await db.doc('patients/'+fixture.patient.id).update({name:'Captura concurrente'});
    return run(work);
  };
  try{
    await assert.rejects(applyPatientRepair(db,plan,fixture.operator),{message:'reviewed-source-changed'});
    assert.equal((await fixture.read()).name,'Captura concurrente');
    assert.equal((await fixture.read()).otpPassword,fixture.patient.otpPassword);
    assert.equal((await db.doc('patientCredentials/'+fixture.patient.id).get()).exists,false);
  }finally{db.runTransaction=run;}
});
