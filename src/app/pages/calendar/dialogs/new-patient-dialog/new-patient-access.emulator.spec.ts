/// <reference types="node" />
import { createRequire } from 'node:module';
import { TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { provideNativeDateAdapter } from '@angular/material/core';
import { MatDialogRef } from '@angular/material/dialog';
import { Clipboard } from '@angular/cdk/clipboard';
import { NewPatientDialog } from './new-patient-dialog';
import { FirebaseService } from '../../../../core/firebase/firebase.service';
import { AuthService } from '../../../../core/services/auth.service';
import { AlertService } from '../../../../core/services/alert.service';

const transport = vi.hoisted(() => vi.fn());
vi.mock('firebase/functions', () => ({ getFunctions: vi.fn(() => ({})), httpsCallable: vi.fn(() => transport) }));
const local = process.env['FIRESTORE_EMULATOR_HOST'] === '127.0.0.1:8187' && process.env['GCLOUD_PROJECT'] === 'demo-lilcare-p01';
const requireFixture = createRequire(process.cwd() + '/package.json');

describe.skipIf(!local)('New patient access: real creation and owner permission with local Firestore', () => {
  let backend: any;
  afterEach(async () => { TestBed.resetTestingModule(); await backend?.dispose(); backend = null; });

  async function setup() {
    backend = await requireFixture('./security/p01/patient-profile-save-fixture.cjs').createPatientProfileFixture();
    transport.mockReset();
    const sdk = await import('firebase/functions');
    vi.mocked(sdk.httpsCallable).mockImplementation((_functions, name) => {
      const callable = async (request: unknown) => ({ data: await ({
        createClinicPatient: () => backend.register(request),
        getClinicPatientAccess: () => backend.readAccess(request),
        sendClinicEmail: () => backend.sendAccess(request),
      } as Record<string, () => Promise<unknown>>)[name]() });
      return Object.assign(callable, { stream: vi.fn() }) as any;
    });
    const actor = { currentDoctor: backend.user };
    const clipboard = { copy: vi.fn().mockReturnValue(true) };
    TestBed.configureTestingModule({ imports: [NewPatientDialog, NoopAnimationsModule], providers: [
      provideNativeDateAdapter(),
      { provide: FirebaseService, useValue: { auth: { app: {}, currentUser: { uid: backend.principal.authUid } }, firestore: {} } },
      { provide: AuthService, useValue: actor },
      { provide: AlertService, useValue: { success: vi.fn(), error: vi.fn() } },
      { provide: MatDialogRef, useValue: { close: vi.fn() } },
      { provide: Clipboard, useValue: clipboard },
    ] });
    const fixture = TestBed.createComponent(NewPatientDialog);
    const component = fixture.componentInstance as any;
    component.setPatients([]);
    fixture.detectChanges();
    return { fixture, component, clipboard };
  }

  it('the Doctor can retrieve and copy the actual generated password after SMTP failure', async () => {
    const { fixture, component, clipboard } = await setup();
    component.form.setValue({ fullName: 'Paciente Nuevo', birthDate: new Date(2020, 0, 1), email: 'new-family@example.test',
      secondaryEmail: 'new-secondary@example.test', fatherName: 'Tutor', motherName: 'Tutora', phone: '5512345678' });
    await component.save();
    await vi.waitFor(() => expect(component.accessLoading()).toBe(false));
    fixture.detectChanges();
    const patient = component.createdPatient();
    expect(patient.doctorId).toBe(backend.user.uid);
    expect(component.deliveryMessage()).toContain('no confirmado');
    const current = await backend.readAccess({ patientId: patient.id });
    expect(current.password).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
    expect(fixture.nativeElement.querySelector('.access-password').textContent.trim()).toBe(current.password);
    fixture.nativeElement.querySelector('button[aria-label="Copiar datos de acceso del paciente"]').click();
    expect(clipboard.copy).toHaveBeenCalledWith(expect.stringContaining(current.password));
    const stored = (await backend.operator.db.doc('patients/' + patient.id).get()).data();
    expect(stored.otpPassword).toBeUndefined();
    await backend.useAssignedAssistant();
    await expect(backend.readAccess({ patientId: patient.id })).rejects.toMatchObject({ code: 'permission-denied' });
  });
});
