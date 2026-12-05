// Real server mutations against a disposable local emulator. No production fallback.
const {createRequire} = require('node:module');
const {randomUUID, randomBytes} = require('node:crypto');
const server = createRequire(require('node:path').resolve(__dirname, '../../functions/package.json'));

exports.createPatientProfileFixture = async function(profileComplete = false, {legacy = false} = {}) {
  if (process.env.FIRESTORE_EMULATOR_HOST !== '127.0.0.1:8187' || process.env.GCLOUD_PROJECT !== 'demo-lilcare-p01') {
    throw Error('Only the local synthetic Firestore emulator is allowed.');
  }
  const {initializeApp, deleteApp} = server('firebase-admin/app');
  const {getFirestore, Timestamp} = server('firebase-admin/firestore');
  const {mutateClinicData} = server('./lib/clinic-operations.js');
  const {BASIC_PATIENT_FIELDS, pickClinicFields} = server('./lib/clinic-data.js');
  const {clinicPatientSummary, authenticateClinicPatient} = server('./lib/clinic-auth.js');
  const {decryptPatientPassword, managePatientCredential} = server('./lib/patient-credentials.js');
  const {createClinicPatientRecord} = server('./lib/clinic-patients.js');
  const {deliverClinicEmail} = server('./lib/clinic-mail.js');
  const {readPatientPortal} = server('./lib/clinic-patient-portal.js');
  const suffix = randomUUID();
  const app = initializeApp({projectId:'demo-lilcare-p01'}, 'profile-'+suffix);
  const db = getFirestore(app);
  db.settings({host:'127.0.0.1:8187',ssl:false});
  const doctorId = 'doctor-'+suffix, authUid = 'auth-'+suffix, leaseId = 'lease-'+suffix;
  const now = Date.now(), encryptionSecret = randomBytes(32).toString('hex'), uniquenessSecret = randomBytes(32).toString('hex');
  const user = {uid:doctorId,firebaseUid:authUid,role:'doctor',name:'Doctor sintetico',email:'doctor@example.test',pending:false,profileComplete:true};
  const principal = {authUid,userId:doctorId,doctorId,role:'doctor',active:true};
  const patient = {doctorId,name:'Paciente',lastName:'Ejemplo',birthDate:'2020-01-15',
    email:'family@example.test',secondaryEmail:'secondary@example.test',phone:'5512345678',secondaryPhone:'5598765432',
    fatherName:'Padre',motherName:'Madre',referredBy:'Referente anterior',profileComplete,
    bloodType:'O+',birthWeight:3.2,birthHeight:49,headCircumference:34,sex:1,birthMethod:'vaginal',
    hasAllergies:false,allergies:'',hasBeenHospitalized:false,hospitalizationReason:'',hasDisease:false,diseaseDescription:'',takesMedication:false,medicationDescription:'',
    legacyMedicalNote:'Preservar informacion previa',
    vaccinationRecord:{BCG:{'Al nacer':{applied:true,applicationDate:'2020-01-15',batchNumber:'LOT-SYN',institution:'Clinica sintetica',notes:'Nota previa'}},
      'Vacuna historica':{'Dosis adicional':{applied:true,notes:'Preservar dosis previa'}}}};
  if (!profileComplete) {
    for (const field of ['bloodType','birthWeight','birthHeight','headCircumference','sex','birthMethod',
      'hasAllergies','allergies','hasBeenHospitalized','hospitalizationReason','hasDisease','diseaseDescription','takesMedication','medicationDescription']) delete patient[field];
  }
  await db.doc('users/'+doctorId).set(user);
  await db.doc('securityPrincipals/'+authUid).set(principal);
  await db.doc('clinicSessions/'+leaseId).set({authUid,role:'doctor',active:true,expiresAt:Timestamp.fromMillis(now+3600000)});
  let currentToken={uid:authUid,clinicSessionId:leaseId};
  const auth = {verifyIdToken:async()=>currentToken};
  let patientId;
  if (legacy) {
    // Reproduce the previous client's actual UUID + patient.otpPassword contract.
    // This is synthetic local data, not a migration or a production fallback.
    patientId=randomUUID();
    Object.assign(patient,{id:patientId,otpPassword:'AB2345'});
    await db.doc('patients/'+patientId).set(patient);
  } else {
    // Exercise the actual protected registration contract, including its credential
    // and ownership writes; do not assume manual credential seeding matches it.
    const created = await createClinicPatientRecord(db,auth,'Bearer synthetic',{
      operationId:'register-'+suffix,patient:pickClinicFields(patient,BASIC_PATIENT_FIELDS),
    },{enabled:true,encryptionSecret,uniquenessSecret});
    patientId=created.patient.id;
    patient.id=patientId;
    await db.doc('patients/'+patientId).update(patient);
    await db.doc('patientDirectory/'+patientId).set({...pickClinicFields(patient,BASIC_PATIENT_FIELDS),id:patientId,doctorId,profileComplete});
    await db.doc('patientPortal/'+patientId).set(clinicPatientSummary(patient));
  }
  const fixture = {patient,user,principal,lease:{id:leaseId,expiresAt:now+3600000},calls:[],failures:[],
    operator:{db,encryptionSecret,uniquenessSecret},
    failWrites:false,
    async save(payload) {
      fixture.calls.push(payload);
      try {
        // Reject the real emulator commit atomically after validation/authorization.
        const store = fixture.failWrites ? {
          doc:path=>db.doc(path), collection:path=>db.collection(path),
          runTransaction:work=>db.runTransaction(tx=>work(new Proxy(tx,{
            get(target,key) {
              if(key==='update')return (ref,data)=>ref.path==='patients/'+patientId
                ? target.update(ref,data,{lastUpdateTime:Timestamp.fromMillis(1)}) : target.update(ref,data);
              const value=Reflect.get(target,key,target);
              return typeof value==='function'?value.bind(target):value;
            },
          }))),
        } : db;
        return await mutateClinicData(store,auth,'Bearer synthetic',payload,{enabled:true,encryptionSecret});
      } catch(error) {fixture.failures.push(error);throw error;}
    },
    async read() {return (await db.doc('patients/'+patientId).get()).data();},
    async directory() {return (await db.doc('patientDirectory/'+patientId).get()).data();},
    async access(encryptionOverride = encryptionSecret) {
      return managePatientCredential(db,auth,'Bearer synthetic','read',{patientId},{enabled:true,encryptionSecret:encryptionOverride});
    },
    async register(request) {
      return createClinicPatientRecord(db,auth,'Bearer synthetic',request,{enabled:true,encryptionSecret,uniquenessSecret});
    },
    async readAccess(request) {
      return managePatientCredential(db,auth,'Bearer synthetic','read',request,{enabled:true,encryptionSecret});
    },
    async sendAccess(request) {
      return deliverClinicEmail(db,auth,'Bearer synthetic',request,{enabled:true,encryptionSecret},async()=>{
        throw new Error('Synthetic SMTP failure: no email transport used');
      });
    },
    async renew(access) {
      return managePatientCredential(db,auth,'Bearer synthetic','rotate',{patientId,operationId:'renew-'+suffix,
        expectedVersion:access.credentialVersion,expectedEpoch:access.credentialEpoch},{enabled:true,encryptionSecret,uniquenessSecret});
    },
    async login(password, email = patient.email) {
      return authenticateClinicPatient(db,{email,password},{enabled:true,limiterSecret:uniquenessSecret,transportAddress:'127.0.0.1'});
    },
    async portal(token, action = 'session', data = {}) {
      return readPatientPortal(db,{sessionToken:token,action,data});
    },
    async addSibling() {
      const result=await createClinicPatientRecord(db,auth,'Bearer synthetic',{
        operationId:'sibling-'+suffix,patient:{...pickClinicFields(patient,BASIC_PATIENT_FIELDS),name:'Hermano',
          email:'other-family@example.test',secondaryEmail:patient.email},confirmedDuplicates:['email'],
      },{enabled:true,encryptionSecret,uniquenessSecret});
      const access=await managePatientCredential(db,auth,'Bearer synthetic','read',{patientId:result.patient.id},{enabled:true,encryptionSecret});
      return {patient:result.patient,access};
    },
    async password() {return decryptPatientPassword((await db.doc('patientCredentials/'+patientId).get()).data(),encryptionSecret);},
    async makeForeign() {await db.doc('patients/'+patientId).update({doctorId:'other-doctor'});},
    async removeCredential() {await db.doc('patientCredentials/'+patientId).delete();},
    async blockDeletion() {await db.doc('patientDeletionJobs/'+patientId).set({doctorId,blocked:true});},
    async useAssignedAssistant() {
      const assistantId='assistant-'+suffix,assistantAuthUid='assistant-auth-'+suffix,assistantLeaseId='assistant-lease-'+suffix;
      await db.doc('users/'+assistantId).set({uid:assistantId,firebaseUid:assistantAuthUid,role:'assistant',
        name:'Asistente sintetico',email:'assistant@example.test',createdBy:doctorId,pending:false,profileComplete:true});
      await db.doc('securityPrincipals/'+assistantAuthUid).set({authUid:assistantAuthUid,userId:assistantId,doctorId,role:'assistant',active:true});
      await db.doc('clinicSessions/'+assistantLeaseId).set({authUid:assistantAuthUid,role:'assistant',active:true,expiresAt:Timestamp.fromMillis(Date.now()+3600000)});
      currentToken={uid:assistantAuthUid,clinicSessionId:assistantLeaseId};
    },
    async dispose() {await db.terminate();await deleteApp(app);},
  };
  return fixture;
};
