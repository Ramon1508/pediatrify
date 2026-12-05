import {createRequire} from 'node:module';
import {randomBytes} from 'node:crypto';
import {fingerprint} from './operator-policy.mjs';

const require=createRequire(new URL('../../functions/package.json',import.meta.url));
const {FieldPath,FieldValue,Timestamp}=require('firebase-admin/firestore');
const {trustedClinicDoctor,clinicPatientSummary,derivePatientVerifier,validCredentialRevision}=require('./lib/clinic-auth.js');
const {BASIC_PATIENT_FIELDS,pickClinicFields,validClinicId}=require('./lib/clinic-data.js');
const {validStaffId}=require('./lib/clinic-identifiers.js');
const {patientCredentialEmails,patientPasswordFingerprint,encryptPatientPassword,
  claimNewPatientCredential,PatientPasswordCollision}=require('./lib/patient-credentials.js');

const targets=['patientCredentials','patientDirectory','patientPortal','patientSessionStatus'];
const version=snapshot=>snapshot.updateTime?[snapshot.updateTime.seconds,snapshot.updateTime.nanoseconds]:null;
const sameVersion=(snapshot,expected)=>JSON.stringify(version(snapshot))===JSON.stringify(expected);
const versionValid=value=>Array.isArray(value)&&value.length===2&&Number.isSafeInteger(value[0])&&value[0]>=0
  &&Number.isSafeInteger(value[1])&&value[1]>=0&&value[1]<1e9;
const keys=['schema','kind','project','database','patientId','doctorId','doctorAuthUid','sourceVersion',
  'doctorVersion','authorityVersion','repairId','createdAt','approved'];
const check=(condition,reason)=>{if(!condition)throw Error(reason);};
const planFingerprint=plan=>fingerprint(Object.fromEntries(keys.filter(key=>key!=='approved').map(key=>[key,plan[key]])));

async function metadata(tx,db,collection,id,fields){
  const snapshot=await tx.get(db.collection(collection).where(FieldPath.documentId(),'==',id).select(...fields).limit(1));
  return snapshot.docs[0]??null;
}

/** Read ONLY technical metadata; no patient contacts, password or clinical fields. */
export async function preparePatientRepair(db,{project,database,patientId}){
  check(project===db.projectId&&database==='(default)'&&validClinicId(patientId),'repair-target-invalid');
  return db.runTransaction(async tx=>{
    const source=await metadata(tx,db,'patients',patientId,['id','doctorId']);
    const patient=source?.data();
    check(patient?.id===patientId&&validStaffId(patient.doctorId),'patient-binding-invalid');
    const doctorSnapshot=await metadata(tx,db,'users',patient.doctorId,['uid','role','firebaseUid','pending','profileComplete']);
    const doctor=doctorSnapshot?.data();
    check(doctor?.uid===patient.doctorId&&doctor.role==='doctor'&&doctor.profileComplete===true&&doctor.pending!==true
      &&validClinicId(doctor.firebaseUid),'doctor-binding-invalid');
    const authoritySnapshot=await metadata(tx,db,'securityPrincipals',doctor.firebaseUid,['authUid','userId','doctorId','role','active']);
    const authority=authoritySnapshot?.data();
    check(authority?.active===true&&authority.role==='doctor'&&authority.authUid===doctor.firebaseUid
      &&authority.userId===patient.doctorId&&authority.doctorId===patient.doctorId,'doctor-binding-invalid');
    for(const [collection,id] of [['patientDeletionJobs',patientId],['staffDeletionJobs',patient.doctorId]]){
      check(!await metadata(tx,db,collection,id,[]),'deletion-in-progress');
    }
    for(const collection of targets)check(!await metadata(tx,db,collection,patientId,[]),'protected-state-present');
    return {schema:1,kind:'patient-p01-repair',project,database,patientId,doctorId:patient.doctorId,doctorAuthUid:doctor.firebaseUid,
      sourceVersion:version(source),doctorVersion:version(doctorSnapshot),authorityVersion:version(authoritySnapshot),
      repairId:'repair-'+randomBytes(24).toString('hex'),createdAt:new Date().toISOString(),approved:false};
  });
}

/** Trusted operator only. No endpoint, client fallback, role grant, or caller-supplied password. */
export async function applyPatientRepair(db,plan,{encryptionSecret,uniquenessSecret,now=Date.now()}){
  check(plan&&Object.keys(plan).length===keys.length&&Object.keys(plan).every(key=>keys.includes(key))
    &&plan.schema===1&&plan.kind==='patient-p01-repair'&&plan.approved===true&&plan.project===db.projectId&&plan.database==='(default)'
    &&validClinicId(plan.patientId)&&validStaffId(plan.doctorId)&&validClinicId(plan.doctorAuthUid)
    &&/^repair-[a-f0-9]{48}$/.test(plan.repairId)&&versionValid(plan.sourceVersion)&&versionValid(plan.doctorVersion)
    &&versionValid(plan.authorityVersion)&&typeof plan.createdAt==='string'&&Number.isFinite(Date.parse(plan.createdAt))
    &&Number.isFinite(now),'reviewed-plan-invalid');
  const receiptRef=db.doc('patientRepairOperations/'+plan.repairId);
  const planHash=planFingerprint(plan);
  const inspect=async tx=>{
    const receipt=(await tx.get(receiptRef)).data();
    await trustedClinicDoctor(tx,db,plan.doctorId);
    const source=await tx.get(db.doc('patients/'+plan.patientId));
    const patient=source.data();
    check(patient?.id===plan.patientId&&patient.doctorId===plan.doctorId,'patient-binding-invalid');
    check(!(await tx.get(db.doc('patientDeletionJobs/'+plan.patientId))).exists,'deletion-in-progress');
    if(receipt){
      const credential=(await tx.get(db.doc('patientCredentials/'+plan.patientId))).data();
      check(receipt.planHash===planHash&&receipt.patientId===plan.patientId&&receipt.doctorId===plan.doctorId
        &&credential?.patientId===plan.patientId&&credential.doctorId===plan.doctorId&&validCredentialRevision(credential)
        &&credential.credentialEpoch===receipt.credentialEpoch&&credential.credentialVersion>=receipt.credentialVersion,'repair-receipt-conflict');
      return {alreadyApplied:true};
    }
    const doctor=await tx.get(db.doc('users/'+plan.doctorId));
    const authority=await tx.get(db.doc('securityPrincipals/'+plan.doctorAuthUid));
    check(sameVersion(source,plan.sourceVersion)&&sameVersion(doctor,plan.doctorVersion)
      &&sameVersion(authority,plan.authorityVersion),'reviewed-source-changed');
    for(const collection of targets)check(!(await tx.get(db.doc(collection+'/'+plan.patientId))).exists,'protected-state-present');
    return {patient,alreadyApplied:false};
  };
  const initial=await db.runTransaction(inspect);
  if(initial.alreadyApplied)return {repaired:true,alreadyApplied:true};
  const password=initial.patient.otpPassword;
  check(typeof password==='string'&&/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/.test(password),'legacy-password-requires-review');
  const stamp=Timestamp.fromMillis(now);
  const credential={patientId:plan.patientId,doctorId:plan.doctorId,loginEmails:patientCredentialEmails(initial.patient),
    credentialEpoch:randomBytes(16).toString('hex'),credentialVersion:1,
    passwordFingerprint:patientPasswordFingerprint(password,uniquenessSecret),createdAt:stamp,updatedAt:stamp};
  credential.verifier=await derivePatientVerifier(password);
  credential.encryptedPassword=encryptPatientPassword(password,encryptionSecret,credential);
  try{
    return await db.runTransaction(async tx=>{
      const current=await inspect(tx);
      if(current.alreadyApplied)return {repaired:true,alreadyApplied:true};
      // All fresh reads precede claimNewPatientCredential's atomic writes.
      await claimNewPatientCredential(tx,db,credential);
      tx.create(db.doc('patientDirectory/'+plan.patientId),{...pickClinicFields(current.patient,BASIC_PATIENT_FIELDS),
        id:plan.patientId,doctorId:plan.doctorId,profileComplete:current.patient.profileComplete??false});
      tx.create(db.doc('patientPortal/'+plan.patientId),clinicPatientSummary(current.patient));
      tx.update(db.doc('patients/'+plan.patientId),{otpPassword:FieldValue.delete()});
      tx.create(receiptRef,{planHash,patientId:plan.patientId,doctorId:plan.doctorId,
        credentialEpoch:credential.credentialEpoch,credentialVersion:1,createdAt:stamp});
      tx.create(db.doc('auditLog/'+plan.repairId),{id:plan.repairId,action:'patient.p01.repair',entityType:'patient',
        entityId:plan.patientId,doctorId:plan.doctorId,performedBy:'trusted-operator',timestamp:stamp});
      return {repaired:true,alreadyApplied:false};
    });
  }catch(error){
    if(error instanceof PatientPasswordCollision)throw Error('password-reservation-conflict');
    throw error;
  }
}
