import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of } from 'rxjs';
import { ClinicGatewayService } from '../services/clinic-gateway.service';
import { PatientRepository } from './patient.repository';
import { FirebaseService } from '../firebase/firebase.service';

const fixture = vi.hoisted(() => {
  const patients = [
    { id: 'own-child', doctorId: 'doctor-one', birthDate: '2025-01-01' },
    { id: 'other-child', doctorId: 'doctor-two', birthDate: '2025-01-02' },
    { id: 'legacy-child', birthDate: '2025-01-03' },
    { id: 'empty-owner', doctorId: '', birthDate: '2025-01-04' },
  ];
  const snapshot = (q: any) => ({
    docs: patients.filter((p: any) => q.constraints.every((condition: any) =>
      condition.operator === '==' && p[condition.field] === condition.value))
      .map((p) => ({ id: p.id, data: () => p })),
  });
  const unsubscribe = vi.fn();
  return {
    getDocs: vi.fn(async (q: any) => snapshot(q)),
    onSnapshot: vi.fn((q: any, next: any, _error: any) => {
      next(snapshot(q));
      return unsubscribe;
    }),
    unsubscribe,
  };
});

vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, name: string) => ({ name }),
  query: (collection: unknown, ...constraints: unknown[]) => ({ collection, constraints }),
  where: (field: string, operator: string, value: unknown) => ({ field, operator, value }),
  getDocs: fixture.getDocs,
  onSnapshot: fixture.onSnapshot,
  doc: vi.fn(), getDoc: vi.fn(), setDoc: vi.fn(), updateDoc: vi.fn(), deleteDoc: vi.fn(),
  serverTimestamp: vi.fn(),
}));

describe('PatientRepository scoped reads', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.configureTestingModule({
      providers: [PatientRepository, { provide: FirebaseService, useValue: { firestore: {} } },
        { provide: ClinicGatewayService, useValue: { mutate: vi.fn().mockResolvedValue(undefined), principal: () => ({ role: 'doctor', doctorId: 'doctor-one' }), scope$: of({ role: 'doctor', doctorId: 'doctor-one' }) } }],
    });
  });

  it('queries only the requested doctor without including unrelated or unowned children', async () => {
    const repo = TestBed.inject(PatientRepository);
    expect((await repo.getPatientsByDoctor('doctor-one')).map((p) => p.id)).toEqual(['own-child']);
    expect(await repo.getPatientsByDoctor('doctor-two')).toEqual([]);
  });

  it('loads the assigned doctor directory for assistants without requesting private patient documents', async () => {
    const principal = { role: 'assistant', userId: 'assistant-test', doctorId: 'doctor-one' };
    TestBed.overrideProvider(ClinicGatewayService, { useValue: { principal: () => principal, scope$: of(principal) } });
    const repo = TestBed.inject(PatientRepository);
    expect((await repo.getPatientsByDoctor('doctor-one')).map(patient => patient.id)).toEqual(['own-child']);
    expect(fixture.getDocs).toHaveBeenCalledWith(expect.objectContaining({ collection: { name: 'patientDirectory' } }));
    expect((await firstValueFrom(repo.watchPatientsByDoctor('doctor-one'))).map(patient => patient.id)).toEqual(['own-child']);
    expect(fixture.onSnapshot).toHaveBeenCalledWith(expect.objectContaining({ collection: { name: 'patientDirectory' } }), expect.any(Function), expect.any(Function));
    fixture.getDocs.mockClear(); fixture.onSnapshot.mockClear();
    expect(await repo.getPatientsByDoctor('doctor-two')).toEqual([]);
    expect(await repo.getPatientsByDoctor('assistant-test')).toEqual([]);
    expect(fixture.getDocs).not.toHaveBeenCalled();
    expect(fixture.onSnapshot).not.toHaveBeenCalled();
  });

  it('normalizes real text measurements, dates and blank optional circumference before the protected operation', async () => {
    const repo=TestBed.inject(PatientRepository);
    const gateway=TestBed.inject(ClinicGatewayService);
    const patch=await repo.updatePatient('own-child',{doctorId:'untrusted-owner',birthWeight:'3.5',birthHeight:'51.2',headCircumference:'',
      email:' FAMILY@EXAMPLE.TEST ',secondaryEmail:undefined,birthDate:new Date(2020,0,15)} as any);
    expect(gateway.mutate).toHaveBeenCalledExactlyOnceWith('patient.update','own-child',{
      birthWeight:3.5,birthHeight:51.2,headCircumference:null,email:'family@example.test',birthDate:'2020-01-15',
    });
    expect(patch).toEqual({birthWeight:3.5,birthHeight:51.2,headCircumference:null,email:'family@example.test',birthDate:'2020-01-15'});
  });

  it.each(['abc','-1','0','1e3','',null,NaN,Infinity])('rejects an invalid required measure %j instead of erasing or coercing it', async value => {
    await expect(TestBed.inject(PatientRepository).updatePatient('own-child',{birthWeight:value} as any)).rejects.toThrow('números positivos');
    expect(TestBed.inject(ClinicGatewayService).mutate).not.toHaveBeenCalled();
  });

  it('does not return an acknowledged local patch when protected persistence fails', async () => {
    const gateway=TestBed.inject(ClinicGatewayService);
    vi.mocked(gateway.mutate).mockRejectedValueOnce(new Error('persistence failed'));
    await expect(TestBed.inject(PatientRepository).updatePatient('own-child',{birthWeight:3.5})).rejects.toThrow('persistence failed');
  });

  it('keeps the realtime query scoped and releases its listener', async () => {
    const patients = await firstValueFrom(TestBed.inject(PatientRepository).watchPatientsByDoctor('doctor-one'));
    expect(patients.map((p) => p.id)).toEqual(['own-child']);
    expect(fixture.unsubscribe).toHaveBeenCalledOnce();
  });

  it.each(['', '   '])('does not query unowned records for an empty doctor scope (%s)', async (doctorId) => {
    const repo = TestBed.inject(PatientRepository);
    expect(await repo.getPatientsByDoctor(doctorId)).toEqual([]);
    expect(await firstValueFrom(repo.watchPatientsByDoctor(doctorId))).toEqual([]);
    expect(fixture.getDocs).not.toHaveBeenCalled();
    expect(fixture.onSnapshot).not.toHaveBeenCalled();
  });

  it('propagates listener errors to the caller', () => {
    const failure = new Error('Synthetic denied read');
    fixture.onSnapshot.mockImplementationOnce((_query, _next, error) => {
      error(failure);
      return fixture.unsubscribe;
    });
    const onError = vi.fn();
    TestBed.inject(PatientRepository).watchPatientsByDoctor('doctor-one').subscribe({ error: onError });
    expect(onError).toHaveBeenCalledWith(failure);
    expect(fixture.unsubscribe).toHaveBeenCalledOnce();
  });
});
