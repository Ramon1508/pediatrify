/// <reference types="node" />
import { createRequire } from 'node:module';
import { TestBed } from '@angular/core/testing';
import { provideNativeDateAdapter } from '@angular/material/core';
import { MatDialog } from '@angular/material/dialog';
import { Router } from '@angular/router';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { PatientLogin } from './patient-login';
import { Calendar } from '../calendar/calendar';
import { AuthService } from '../../core/services/auth.service';
import { ClinicGatewayService } from '../../core/services/clinic-gateway.service';
import { FirebaseService } from '../../core/firebase/firebase.service';
import { StaffInvitationService } from '../../core/services/staff-invitation.service';
import { AlertService } from '../../core/services/alert.service';
import { NotificationService } from '../../core/services/notification.service';
import { authGuard } from '../../core/guards/auth.guard';
import { patientGuard } from '../../core/guards/patient.guard';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('firebase/auth', () => ({
  onIdTokenChanged: vi.fn((_auth, callback) => { queueMicrotask(() => callback(null)); return vi.fn(); }),
  signOut: vi.fn(), signInWithEmailAndPassword: vi.fn(), signInWithCustomToken: vi.fn(),
  RecaptchaVerifier: vi.fn(), linkWithPhoneNumber: vi.fn(), updatePassword: vi.fn(),
}));
vi.mock('firebase/functions', () => ({
  getFunctions: vi.fn(() => ({})),
  httpsCallable: vi.fn((_functions, name) => Object.assign(async (data: unknown) => ({ data: await rpc(name, data) }), {
    stream: async (data: unknown, options: { signal: AbortSignal }) => {
      let finish!: () => void;
      const completion = new Promise<void>(resolve => { finish = resolve; });
      options.signal.addEventListener('abort', () => finish(), { once: true });
      if (options.signal.aborted) finish();
      return { data: completion, stream: (async function* () {
        if (options.signal.aborted) return;
        const value = await rpc(name, data);
        if (!options.signal.aborted) { yield value; await completion; }
      })() };
    },
  })),
}));
const local = process.env['FIRESTORE_EMULATOR_HOST'] === '127.0.0.1:8187' && process.env['GCLOUD_PROJECT'] === 'demo-lilcare-p01';
const requireLocal = createRequire(process.cwd() + '/package.json');
const requireServer = createRequire(process.cwd() + '/functions/package.json');

describe.skipIf(!local)('Patient login form -> actual protected login/portal -> patient guards and Calendar', () => {
  let backend: any;
  const pending = new Set<Promise<unknown>>();
  afterEach(async () => {
    TestBed.resetTestingModule();
    for (let i = 0; i < 12; i++) await Promise.resolve();
    while (pending.size) await Promise.allSettled([...pending]);
    await backend?.dispose(); backend = null;
  });

  it.each(['primary', 'secondary', 'sibling-password'] as const)('loads the guardian family using %s credentials without Firebase sign-in', async kind => {
    backend = await requireLocal('./security/p01/patient-profile-save-fixture.cjs').createPatientProfileFixture();
    const sibling = await backend.addSibling();
    const access = await backend.access();
    const db = backend.operator.db;
    await db.runTransaction(async (tx: any) => requireServer('./lib/clinic-data.js').writeClinicUserProjections(tx, db, backend.user));
    const instance = backend;
    rpc.mockReset().mockImplementation((name, data) => {
      const request = name === 'loginClinicPatient' ? instance.login(data.password, data.email)
        : name === 'patientPortal' ? instance.portal(data.sessionToken, data.action, data.data)
        : Promise.reject(Error('Unexpected endpoint in the isolated patient flow'));
      pending.add(request);
      void request.then(() => pending.delete(request), () => pending.delete(request));
      return request;
    });
    const router = { navigate: vi.fn().mockResolvedValue(true) };
    TestBed.configureTestingModule({ imports: [PatientLogin, Calendar, NoopAnimationsModule], providers: [
      provideNativeDateAdapter(),
      { provide: FirebaseService, useValue: { auth: { app: {}, currentUser: null }, firestore: {} } },
      { provide: StaffInvitationService, useValue: {} }, { provide: Router, useValue: router },
      { provide: AlertService, useValue: { error: vi.fn(), success: vi.fn() } },
      { provide: NotificationService, useValue: {} }, { provide: MatDialog, useValue: { open: vi.fn() } },
    ] });
    const auth = TestBed.inject(AuthService);
    await auth.ready;
    const fixture = TestBed.createComponent(PatientLogin);
    const form = (fixture.componentInstance as any).form;
    const email = kind === 'secondary' ? backend.patient.secondaryEmail : backend.patient.email;
    const password = kind === 'sibling-password' ? sibling.access.password : access.password;
    form.setValue({ email, password });
    await fixture.componentInstance.onSubmit();
    expect((fixture.componentInstance as any).error()).toBe('');
    expect(auth.isPatient).toBe(true);
    expect(auth.currentPatientLoginEmail).toBe(email);
    expect(router.navigate).toHaveBeenCalledWith(['/paciente/calendario']);
    expect(await TestBed.runInInjectionContext(() => authGuard({} as any, { url: '/paciente/calendario' } as any))).toBe(true);
    expect(await TestBed.runInInjectionContext(() => patientGuard({} as any, {} as any))).toBe(true);
    const calendar = TestBed.createComponent(Calendar);
    await calendar.componentInstance.ngOnInit();
    const expected = kind === 'secondary' ? [backend.patient.id] : [backend.patient.id, sibling.patient.id];
    expect((calendar.componentInstance as any).patientChildren().map((child: { id: string }) => child.id).sort()).toEqual(expected.sort());
    expect((calendar.componentInstance as any).configLoading()).toBe(false);
    expect(TestBed.inject(ClinicGatewayService).principal()?.role).toBe('patient');
    const { signInWithCustomToken, signInWithEmailAndPassword } = await import('firebase/auth');
    expect(signInWithCustomToken).not.toHaveBeenCalled();
    expect(signInWithEmailAndPassword).not.toHaveBeenCalled();
  });
});
