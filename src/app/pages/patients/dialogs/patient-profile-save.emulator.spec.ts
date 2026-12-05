/// <reference types="node" />
import { createRequire } from 'node:module';
import { TestBed } from '@angular/core/testing';
import { provideNativeDateAdapter } from '@angular/material/core';
import { MatDialogRef } from '@angular/material/dialog';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { EditPatientDialog } from './edit-patient-dialog/edit-patient-dialog';
import { CompleteProfileDialog } from './complete-profile-dialog/complete-profile-dialog';
import { PatientRepository } from '../../../core/repositories/patient.repository';
import { ClinicGatewayService } from '../../../core/services/clinic-gateway.service';
import { FirebaseService } from '../../../core/firebase/firebase.service';
import { AuthService } from '../../../core/services/auth.service';
import { AlertService } from '../../../core/services/alert.service';

const transport = vi.hoisted(()=>vi.fn());
vi.mock('firebase/functions',()=>({getFunctions:vi.fn(()=>({})),httpsCallable:vi.fn(()=>transport)}));
const local = process.env['FIRESTORE_EMULATOR_HOST'] === '127.0.0.1:8187' && process.env['GCLOUD_PROJECT'] === 'demo-lilcare-p01';
const requireFixture = createRequire(process.cwd()+'/package.json');

describe.skipIf(!local)('Patient profile: DOM -> real repository/gateway -> protected server -> local Firestore',()=>{
  let backend:any;
  afterEach(async()=>{TestBed.resetTestingModule();await backend?.dispose();backend=null;});

  async function setup(kind:'edit'|'complete') {
    backend=await requireFixture('./security/p01/patient-profile-save-fixture.cjs').createPatientProfileFixture(kind==='edit');
    transport.mockReset().mockImplementation(async payload=>({data:await backend.save(payload)}));
    const alert={success:vi.fn(),error:vi.fn(),warning:vi.fn()};
    const ref={close:vi.fn()};
    const type=kind==='edit'?EditPatientDialog:CompleteProfileDialog;
    TestBed.configureTestingModule({imports:[type,NoopAnimationsModule],providers:[provideNativeDateAdapter(),
      {provide:FirebaseService,useValue:{auth:{app:{},currentUser:{uid:backend.principal.authUid}},firestore:{}}},
      {provide:AuthService,useValue:{currentDoctor:backend.user}},
      {provide:AlertService,useValue:alert},{provide:MatDialogRef,useValue:ref},
    ]});
    TestBed.inject(ClinicGatewayService).publish({principal:backend.principal,lease:backend.lease,session:{type:'doctor',user:backend.user}});
    // Referral lookup is independent of persistence and not part of this contract test.
    vi.spyOn(TestBed.inject(PatientRepository),'getPatientsByDoctor').mockResolvedValue([]);
    const fixture=TestBed.createComponent(type as typeof EditPatientDialog);
    const component=fixture.componentInstance as any;
    component.setPatient(backend.patient);
    if(kind==='edit')component.switchToEdit();
    component.form.patchValue({fullName:'Paciente Actualizado',bloodType:'O+',sex:1,birthMethod:'vaginal',hasAllergies:true,allergies:'Polen',
      hasBeenHospitalized:true,hospitalizationReason:'Observacion',hasDisease:true,diseaseDescription:'Asma',
      takesMedication:true,medicationDescription:'Medicamento sintetico',email:'new-family@example.test'});
    fixture.detectChanges();await fixture.whenStable();fixture.detectChanges();
    function enter(field:string,value:string) {
      const input=fixture.nativeElement.querySelector(`input[formControlName="${field}"]`) as HTMLInputElement;
      expect(input,field+' rendered').not.toBeNull();
      input.value=value;input.dispatchEvent(new Event('input'));fixture.detectChanges();
    }
    enter('birthWeight','3.5');enter('birthHeight','51.2');enter('headCircumference','');
    component.toggleDose('Hepatitis B','Al nacer');
    expect(component.form.valid).toBe(true);
    expect(component.form.controls.birthWeight.value).toBe('3.5');
    return {component,fixture,alert,ref};
  }

  it.each(['complete','edit'] as const)('saves %s using valid values actually entered in the text inputs',async kind=>{
    const {component,alert,ref}=await setup(kind);
    const password=await backend.password();
    await component.save();
    expect(backend.calls).toHaveLength(1);
    expect(backend.failures.map((error:any)=>error.code)).toEqual([]);
    const stored=await backend.read();
    expect(stored).toMatchObject({name:'Paciente',lastName:'Actualizado',birthWeight:3.5,birthHeight:51.2,headCircumference:null,
      hasAllergies:true,allergies:'Polen',hasBeenHospitalized:true,hospitalizationReason:'Observacion',hasDisease:true,diseaseDescription:'Asma',
      takesMedication:true,medicationDescription:'Medicamento sintetico',email:'new-family@example.test',secondaryEmail:'secondary@example.test',
      secondaryPhone:'5598765432',legacyMedicalNote:'Preservar informacion previa',profileComplete:true});
    expect(stored.vaccinationRecord.BCG['Al nacer']).toEqual(backend.patient.vaccinationRecord.BCG['Al nacer']);
    expect(stored.vaccinationRecord['Hepatitis B']['Al nacer'].applied).toBe(true);
    expect(stored.vaccinationRecord['Vacuna historica']).toEqual(backend.patient.vaccinationRecord['Vacuna historica']);
    expect(await backend.password()).toBe(password);
    expect(await backend.directory()).toMatchObject({name:'Paciente',lastName:'Actualizado',profileComplete:true,email:'new-family@example.test'});
    expect(alert.error).not.toHaveBeenCalled();
    if(kind==='complete')expect(ref.close).toHaveBeenCalledWith(true);
    else {
      expect(component.patient()).toMatchObject({lastName:'Actualizado',birthWeight:3.5});
      component.setPatient(stored);component.switchToEdit();
      expect(component.form.getRawValue()).toMatchObject({fullName:'Paciente Actualizado',birthWeight:3.5,birthHeight:51.2,headCircumference:null});
    }
  });

  it('updates the edited local view after a successful save even with already-numeric prefilled measures',async()=>{
    const {component}=await setup('edit');
    component.form.patchValue({birthWeight:3.5,birthHeight:51.2,headCircumference:null});
    await component.save();
    expect(backend.failures).toEqual([]);
    expect(component.patient()).toMatchObject({lastName:'Actualizado',birthWeight:3.5,allergies:'Polen'});
    component.switchToEdit();component.cancel();
    expect(component.patient().lastName).toBe('Actualizado');
  });

  it.each(['complete','edit'] as const)('keeps %s changes on a real persistence failure and permits retry',async kind=>{
    const {component,alert,ref}=await setup(kind);
    backend.failWrites=true;
    await component.save();
    expect(alert.error).toHaveBeenCalled();expect(alert.success).not.toHaveBeenCalled();
    expect(ref.close).not.toHaveBeenCalled();
    expect(component.form.getRawValue().fullName).toBe('Paciente Actualizado');
    expect((await backend.read()).lastName).toBe('Ejemplo');
    expect((await backend.directory()).lastName).toBe('Ejemplo');
    backend.failWrites=false;alert.error.mockClear();
    await component.save();
    expect(backend.failures.map((error:any)=>error.code)).toEqual([9]); // Real Firestore FAILED_PRECONDITION.
    expect((await backend.read()).lastName).toBe('Actualizado');
    expect(backend.calls[1].operationId).toBe(backend.calls[0].operationId);
    expect(alert.error).not.toHaveBeenCalled();
  });

  it.each(['complete','edit'] as const)('rejects a foreign patient in %s at the protected server',async kind=>{
    const {component,alert,ref}=await setup(kind);
    await backend.makeForeign();
    await component.save();
    expect(backend.failures.map((error:any)=>error.code)).toEqual(['permission-denied']);
    expect((await backend.read()).lastName).toBe('Ejemplo');
    expect(ref.close).not.toHaveBeenCalled();expect(alert.success).not.toHaveBeenCalled();expect(alert.error).toHaveBeenCalled();
  });

  it.each(['complete','edit'] as const)('reproduces the reported %s denial for an owned patient without protected credentials',async kind=>{
    const {component,alert,ref}=await setup(kind);
    await backend.removeCredential();
    await component.save();
    expect(backend.failures).toHaveLength(1);
    expect(backend.failures[0]).toMatchObject({code:'permission-denied',message:'Tu cuenta no puede realizar esta operación.'});
    expect((await backend.read()).lastName).toBe('Ejemplo');
    expect(component.form.getRawValue().fullName).toBe('Paciente Actualizado');
    expect(ref.close).not.toHaveBeenCalled();expect(alert.success).not.toHaveBeenCalled();expect(alert.error).toHaveBeenCalled();
  });

  it.each(['complete','edit'] as const)('blocks %s while the owned patient is being deleted',async kind=>{
    const {component,alert,ref}=await setup(kind);
    await backend.blockDeletion();
    await component.save();
    expect(backend.failures[0]).toMatchObject({code:'permission-denied',message:'Tu cuenta no puede realizar esta operación.'});
    expect((await backend.read()).lastName).toBe('Ejemplo');
    expect(ref.close).not.toHaveBeenCalled();expect(alert.success).not.toHaveBeenCalled();expect(alert.error).toHaveBeenCalled();
  });

  it.each(['complete','edit'] as const)('denies %s for a genuinely authenticated assigned assistant even if the UI says doctor',async kind=>{
    const {component,alert,ref}=await setup(kind);
    await backend.useAssignedAssistant();
    await component.save();
    expect(backend.failures[0]).toMatchObject({code:'permission-denied',message:'Tu cuenta no puede realizar esta operación.'});
    expect((await backend.read()).lastName).toBe('Ejemplo');
    expect(ref.close).not.toHaveBeenCalled();expect(alert.success).not.toHaveBeenCalled();expect(alert.error).toHaveBeenCalled();
  });

  it.each(['complete','edit'] as const)('keeps invalid %s forms out of persistence',async kind=>{
    const {component}=await setup(kind);component.form.controls.birthWeight.setValue('0');
    await component.save();expect(backend.calls).toHaveLength(0);
  });
});
