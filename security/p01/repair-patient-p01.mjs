import {createRequire} from 'node:module';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {dirname,resolve,relative,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {preparePatientRepair,applyPatientRepair} from './patient-repair-policy.mjs';
import {fingerprint} from './operator-policy.mjs';

// One reviewed patient only. Prepare reads technical metadata, never passwords.
// Apply requires explicit approval and loads the exact DEPLOYED key versions in memory.
const require=createRequire(new URL('../../functions/package.json',import.meta.url));
const {initializeApp,applicationDefault,deleteApp}=require('firebase-admin/app');
const {getFirestore}=require('firebase-admin/firestore');
const args=process.argv.slice(2);
const option=key=>{const i=args.indexOf(key);return i<0?undefined:args[i+1];};
const project=option('--project'),database=option('--database'),patientId=option('--patient');
const applying=args.includes('--apply');
if(project!=='lilcare-afdf5'||database!=='(default)'||!patientId||!/^[A-Za-z0-9_-]{1,128}$/.test(patientId)
  ||(applying&&!args.includes('--reviewed'))||(!applying&&!args.includes('--prepare'))){
  throw Error('Specify the approved project, database, patient, and --prepare or --apply --reviewed.');
}
if(process.env.FIRESTORE_EMULATOR_HOST||process.env.FIREBASE_AUTH_EMULATOR_HOST)throw Error('Use the isolated emulator suite instead of the production operator command.');
const root=dirname(fileURLToPath(import.meta.url)),privateRoot=resolve(root,'review-plans');
if(applying&&!option('--plan'))throw Error('Applying requires the exact reviewed plan path.');
const output=resolve(option('--plan')??resolve(privateRoot,'patient-repair-'+Date.now()+'.json'));
const local=relative(privateRoot,output);
if(local.startsWith('..')||isAbsolute(local))throw Error('The plan must stay under security/p01/review-plans.');
const credential=applicationDefault();
const app=initializeApp({projectId:project,credential},'p01-one-patient-repair');
const db=getFirestore(app,database);
const deadline=setTimeout(()=>{console.error(JSON.stringify({error:'operator-timeout',state:applying?'check-receipt-before-retry':'not-applied'}));process.exit(1);},60000);

async function fetchJson(url){
  const token=await credential.getAccessToken();
  const response=await fetch(url,{headers:{Authorization:'Bearer '+token.access_token},signal:AbortSignal.timeout(20000)});
  if(!response.ok)throw Error('operator-service-request-failed');
  return response.json();
}

async function deployedBindings(){
  const metadata=await fetchJson('https://cloudresourcemanager.googleapis.com/v1/projects/'+project+'?fields=projectId,projectNumber');
  const projectIds=new Set([project,String(metadata.projectNumber)]);
  const functions=['createClinicPatient','getClinicPatientAccess','renewClinicPatientAccess','saveClinicData','sendClinicEmail'];
  const configs=await Promise.all(functions.map(async name=>{
    const config=await fetchJson('https://cloudfunctions.googleapis.com/v2/projects/'+project+'/locations/us-central1/functions/'+name+'?fields=serviceConfig%28secretEnvironmentVariables%29');
    return config.serviceConfig?.secretEnvironmentVariables;
  }));
  const read=(entries,key)=>{
    const value=entries?.find(entry=>entry.key===key);
    if(!value||value.secret!==key||!projectIds.has(value.projectId)||!/^\d+$/.test(value.version)||Number(value.version)<1){
      throw Error('deployed-secret-binding-invalid');
    }
    return {secret:key,version:value.version};
  };
  const encryption=configs.map(config=>read(config,'PATIENT_CREDENTIAL_ENCRYPTION_KEY'));
  const uniqueness=[configs[0],configs[2]].map(config=>read(config,'PATIENT_PASSWORD_UNIQUENESS_KEY'));
  if(encryption.some(value=>fingerprint(value)!==fingerprint(encryption[0]))
    ||uniqueness.some(value=>fingerprint(value)!==fingerprint(uniqueness[0])))throw Error('deployed-secret-versions-disagree');
  return {encryption:encryption[0],uniqueness:uniqueness[0]};
}

async function secretValue(binding){
  const result=await fetchJson('https://secretmanager.googleapis.com/v1/projects/'+project+'/secrets/'+binding.secret+'/versions/'+binding.version+':access');
  if(typeof result.payload?.data!=='string')throw Error('server-secret-invalid');
  const value=Buffer.from(result.payload.data,'base64').toString('utf8');
  if(!/^[a-fA-F0-9]{64}$/.test(value))throw Error('server-secret-invalid');
  return value;
}

try{
  if(!applying){
    const plan=await preparePatientRepair(db,{project,database,patientId});
    const runtimeSecrets=await deployedBindings();
    await mkdir(privateRoot,{recursive:true});
    await writeFile(output,JSON.stringify({schema:1,kind:'patient-p01-repair-review',plan,runtimeSecrets},null,2)+'\n',{encoding:'utf8',flag:'wx'});
    console.log(JSON.stringify({prepared:true,patientCount:1,applied:0,plan:relative(resolve(root,'../..'),output)}));
  }else{
    const review=JSON.parse(await readFile(output,'utf8'));
    if(review.schema!==1||review.kind!=='patient-p01-repair-review'||review.plan?.approved!==true
      ||review.plan.project!==project||review.plan.database!==database||review.plan.patientId!==patientId)throw Error('reviewed-plan-invalid');
    const current=await deployedBindings();
    if(fingerprint(current)!==fingerprint(review.runtimeSecrets))throw Error('deployed-secret-bindings-changed');
    const [encryptionSecret,uniquenessSecret]=await Promise.all([secretValue(current.encryption),secretValue(current.uniqueness)]);
    const result=await applyPatientRepair(db,review.plan,{encryptionSecret,uniquenessSecret});
    console.log(JSON.stringify({...result,patientCount:1,passwordPreserved:true}));
  }
}catch(error){
  const safe=new Set(['repair-target-invalid','patient-binding-invalid','doctor-binding-invalid','deletion-in-progress',
    'protected-state-present','reviewed-plan-invalid','reviewed-source-changed','repair-receipt-conflict',
    'legacy-password-requires-review','password-reservation-conflict','operator-service-request-failed',
    'deployed-secret-binding-invalid','deployed-secret-versions-disagree','server-secret-invalid','deployed-secret-bindings-changed']);
  console.error(JSON.stringify({error:safe.has(error?.message)?error.message:'operator-repair-failed',state:applying?'not-confirmed':'not-applied'}));
  process.exitCode=1;
}finally{clearTimeout(deadline);await db.terminate();await deleteApp(app);}
