import { TestBed } from '@angular/core/testing';
import { MatDialogRef } from '@angular/material/dialog';
import { signOut } from 'firebase/auth';
import { authFixture, flushAuth, HOUR } from '../../../../security/p01/angular-auth-fixture';
import { ViewOtpDialog } from '../../pages/patients/dialogs/view-otp-dialog/view-otp-dialog';

const transport = vi.hoisted(() => vi.fn());
vi.mock('firebase/functions', () => ({ getFunctions: vi.fn(() => ({})), httpsCallable: vi.fn(() => transport) }));

describe('Patient password dialog and the Doctor device session', () => {
  beforeEach(() => {
    vi.clearAllMocks(); sessionStorage.clear(); vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 4, 12));
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  });
  afterEach(() => { TestBed.resetTestingModule(); vi.restoreAllMocks(); vi.useRealTimers(); sessionStorage.clear(); });

  it.each(['success', 'functions/permission-denied', 'functions/unauthenticated'])
  ('viewing the password at two minutes preserves the Doctor for another hour of inactivity (%s)', async outcome => {
    TestBed.configureTestingModule({ imports: [ViewOtpDialog], providers: [
      { provide: MatDialogRef, useValue: { close: vi.fn() } },
    ] });
    const { auth, gateway } = authFixture('doctor');
    await auth.loginDoctor('staff@example.test', 'synthetic-password');
    const doctor = auth.currentDoctor;
    await vi.advanceTimersByTimeAsync(119_000);
    // The click that opens the existing modal is user activity, including when
    // the business operation is denied. It must not revoke the Doctor lease.
    document.dispatchEvent(new Event('click'));
    if (outcome === 'success') transport.mockResolvedValue({ data: { password: 'SYN234', credentialVersion: 1, credentialEpoch: 'a'.repeat(32) } });
    else transport.mockRejectedValue({ code: outcome });
    const fixture = TestBed.createComponent(ViewOtpDialog);
    fixture.componentInstance.setPatient({ id: 'synthetic-child', name: 'Paciente', lastName: 'Ejemplo' } as any);
    fixture.detectChanges(); await flushAuth();
    expect((fixture.componentInstance as any).loadFailed()).toBe(outcome !== 'success');
    expect((fixture.componentInstance as any).password()).toBe(outcome === 'success' ? 'SYN234' : '');
    expect(auth.currentDoctor).toBe(doctor);
    expect(signOut).not.toHaveBeenCalled();
    expect(gateway.call).not.toHaveBeenCalledWith('touchClinicSession', { close: true });
    expect(gateway.lease()!.expiresAt).toBe(Date.now() + HOUR);
    await vi.advanceTimersByTimeAsync(HOUR - 1);
    expect(auth.isAuthenticated).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(auth.isAuthenticated).toBe(false);
  });
});
