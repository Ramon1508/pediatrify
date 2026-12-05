import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { provideRouter, Router } from '@angular/router';
import { Subject } from 'rxjs';
import { AppointmentDialogService } from './appointment-dialog.service';
import { AppointmentDialog } from '../../pages/calendar/dialogs/appointment-dialog/appointment-dialog';
import { AuthService } from '../../core/services/auth.service';
import { AlertService } from '../../core/services/alert.service';
import { PatientRepository } from '../../core/repositories/patient.repository';
import { UserRepository } from '../../core/repositories/user.repository';
import { AppointmentRepository } from '../../core/repositories/appointment.repository';

describe('AppointmentDialogService', () => {
  const patient = {id:'child',doctorId:'doctor',name:'Paciente',lastName:'Ejemplo'} as any;
  const segments = {Lun:[{startTime:'09:00',endTime:'13:00'}]};
  function setup() {
    const auth = {currentDoctor:{uid:'doctor',role:'doctor',name:'Doctor',email:'doctor@example.test'} as any,currentPatient:null as any};
    const closed = new Subject<boolean | undefined>();
    const updates = new Subject<any[]>();
    const instance = {setData:vi.fn(),setPrefill:vi.fn(),lockPatient:vi.fn(),setOccupiedSlots:vi.fn(),hideAddPatient:signal(false)};
    const ref = {componentInstance:instance,afterClosed:()=>closed,close:vi.fn()};
    const dialog = {open:vi.fn().mockReturnValue(ref)};
    const patients = {getPatientsByDoctor:vi.fn().mockResolvedValue([patient,{...patient,id:'foreign',doctorId:'other'}])};
    const users = {getUser:vi.fn().mockResolvedValue({...auth.currentDoctor,profileComplete:true,consultationDuration:45,timeSegmentsByDay:segments})};
    const appointments = {getAllByDoctor:vi.fn().mockResolvedValue([]),watchAppointmentsByDoctor:vi.fn().mockReturnValue(updates)};
    const alert = {error:vi.fn()};
    TestBed.configureTestingModule({providers:[provideRouter([]),
      {provide:AuthService,useValue:auth},{provide:MatDialog,useValue:dialog},{provide:AlertService,useValue:alert},
      {provide:PatientRepository,useValue:patients},{provide:UserRepository,useValue:users},{provide:AppointmentRepository,useValue:appointments},
    ]});
    const service = TestBed.inject(AppointmentDialogService);
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router,'navigate');
    return {service,auth,closed,updates,instance,ref,dialog,patients,users,appointments,alert,navigate,router};
  }

  it('opens the existing responsive panel with current scoped patients, availability and appointments', async () => {
    const s = setup();
    const active = {id:'a',date:'2099-01-05',time:'10:00',status:'scheduled'};
    s.appointments.getAllByDoctor.mockResolvedValue([active,{...active,id:'cancelled',status:'cancelled'},{...active,id:'disabled',disabled:true}]);
    await s.service.openForDoctor();
    expect(s.dialog.open).toHaveBeenCalledExactlyOnceWith(AppointmentDialog,{width:'400px',disableClose:false,panelClass:'right-panel'});
    expect(s.instance.setData).toHaveBeenCalledWith(expect.objectContaining({allPatients:[patient],selectedDoctorId:'doctor',
      consultationDuration:45,timeSegmentsByDay:segments,existingAppointments:[active],doctorName:'Doctor',doctorEmail:'doctor@example.test'}));
    expect(s.instance.lockPatient).not.toHaveBeenCalled();
    expect(s.navigate).not.toHaveBeenCalled();
  });

  it('locks the selected History patient without replacing or navigating the origin page', async () => {
    const s = setup(); const url = s.router.url;
    await s.service.openForDoctor({lockedPatientId:'child'});
    expect(s.instance.lockPatient).toHaveBeenCalledExactlyOnceWith('child');
    s.closed.next(undefined);
    expect(s.navigate).not.toHaveBeenCalled(); expect(s.router.url).toBe(url);
  });

  it('updates occupied appointments until the dialog closes after a save', async () => {
    const s = setup(); await s.service.openForDoctor();
    const active = {id:'new',status:'scheduled'};
    s.updates.next([active,{id:'cancelled',status:'cancelled'},{id:'disabled',disabled:true}]);
    expect(s.instance.setOccupiedSlots).toHaveBeenLastCalledWith([],[active]);
    s.closed.next(true);
    s.instance.setOccupiedSlots.mockClear();
    s.updates.next([]);
    expect(s.instance.setOccupiedSlots).not.toHaveBeenCalled();
    expect(s.navigate).not.toHaveBeenCalled();
  });

  it.each(['admin','assistant'])('refuses a %s entry from the doctor-only pages', async role => {
    const s = setup(); s.auth.currentDoctor.role = role;
    expect(await s.service.openForDoctor()).toBeNull();
    expect(s.patients.getPatientsByDoctor).not.toHaveBeenCalled(); expect(s.dialog.open).not.toHaveBeenCalled();
  });

  it('refuses a foreign locked patient and never opens the editor', async () => {
    const s = setup(); expect(await s.service.openForDoctor({lockedPatientId:'foreign'})).toBeNull();
    expect(s.dialog.open).not.toHaveBeenCalled(); expect(s.alert.error).toHaveBeenCalled();
  });

  it('does not open a late result after the account changes', async () => {
    const s = setup(); let finish!: (patients:any[])=>void;
    s.patients.getPatientsByDoctor.mockReturnValueOnce(new Promise(done=>{finish=done;}));
    const pending = s.service.openForDoctor();
    s.auth.currentDoctor = {uid:'other',role:'doctor'}; finish([patient]); await pending;
    expect(s.dialog.open).not.toHaveBeenCalled();
  });

  it('does not open a late result after the origin page is destroyed', async () => {
    const s = setup(); let finish!: (patients:any[])=>void;
    const origin = {destroyed:false,onDestroy:vi.fn()};
    s.patients.getPatientsByDoctor.mockReturnValueOnce(new Promise(done=>{finish=done;}));
    const pending = s.service.openForDoctor({origin});
    origin.destroyed = true; finish([patient]); await pending;
    expect(s.dialog.open).not.toHaveBeenCalled();
  });

  it('reports failed context loading without navigating or opening an incomplete editor', async () => {
    const s = setup(); s.users.getUser.mockRejectedValueOnce(new Error('network'));
    expect(await s.service.openForDoctor()).toBeNull();
    expect(s.dialog.open).not.toHaveBeenCalled(); expect(s.alert.error).toHaveBeenCalled(); expect(s.navigate).not.toHaveBeenCalled();
  });

  it('preserves calendar editing, prefill, family selection and occupancy parameters', () => {
    const s = setup(); s.auth.currentDoctor = null; s.auth.currentPatient = patient;
    const editing = {id:'a',doctorId:'doctor',patientId:'child',date:'2099-01-05',time:'10:00'} as any;
    const data = {allPatients:[patient],selectedDoctorId:'doctor',editingAppointment:editing,patientScheduling:true,
      availableDays:['Lun'],occupiedSlots:['2099-01-05|11:00'],timeSegmentsByDay:segments,consultationDuration:45};
    s.service.open(data,{prefill:{date:'2099-01-06',time:'12:00'},hideAddPatient:true,lockedPatientId:'child'});
    expect(s.instance.setData).toHaveBeenCalledExactlyOnceWith(data);
    expect(s.instance.setPrefill).toHaveBeenCalledExactlyOnceWith('2099-01-06','12:00');
    expect(s.instance.lockPatient).toHaveBeenCalledExactlyOnceWith('child'); expect(s.instance.hideAddPatient()).toBe(true);
  });

  it('keeps assistant scheduling scoped to the assigned doctor and excludes admin', () => {
    const s = setup(); s.auth.currentDoctor = {uid:'assistant',role:'assistant',createdBy:'doctor'};
    expect(s.service.open({allPatients:[patient],selectedDoctorId:'doctor'})).toBe(s.ref);
    expect(s.service.open({allPatients:[patient],selectedDoctorId:'foreign'})).toBeNull();
    s.auth.currentDoctor.role = 'admin';
    expect(s.service.open({allPatients:[patient],selectedDoctorId:'doctor'})).toBeNull();
  });

  it('refuses patient scheduling without doctor permission', () => {
    const s = setup(); s.auth.currentDoctor = null; s.auth.currentPatient = patient;
    expect(s.service.open({allPatients:[patient],selectedDoctorId:'doctor',patientScheduling:false})).toBeNull();
    expect(s.dialog.open).not.toHaveBeenCalled();
  });
});
