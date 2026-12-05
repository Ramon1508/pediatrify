import { TestBed } from '@angular/core/testing';
import { signOut } from 'firebase/auth';
import { onSnapshot } from 'firebase/firestore';
import { authFixture, flushAuth, HOUR, verifiedSession } from '../../../../security/p01/angular-auth-fixture';

describe('ID-token session changes while the login screen is loading', () => {
  beforeEach(() => {
    sessionStorage.clear(); vi.clearAllMocks(); vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2026,11,4,12));
    vi.spyOn(document,'visibilityState','get').mockReturnValue('visible');
  });
  afterEach(() => { TestBed.resetTestingModule(); vi.restoreAllMocks(); vi.useRealTimers(); sessionStorage.clear(); });

  it('does not close a newly opened lease when a prior verification rejects for the same Firebase UID', async () => {
    const { auth, gateway, changeTokenLease } = authFixture('doctor');
    await auth.loginDoctor('staff@example.test','synthetic-password');
    let rejectOld!: (error:unknown)=>void;
    gateway.loadSession.mockImplementationOnce(() => new Promise((_resolve,reject)=>{rejectOld=reject;}));
    const oldRefresh = (auth as any).refreshSession();
    const newer = verifiedSession('doctor'); newer.lease.id = 'new-device';
    gateway.loadSession.mockResolvedValue(newer);
    changeTokenLease('new-device');
    await flushAuth();
    rejectOld({code:'functions/permission-denied'}); await oldRefresh; await flushAuth();
    expect(auth.isAuthenticated).toBe(true);
    expect(gateway.lease()?.id).toBe('new-device');
    expect(gateway.call).not.toHaveBeenCalledWith('touchClinicSession',{close:true});
    expect(signOut).not.toHaveBeenCalled();
  });

  it('ignores the old lease listener after a same-user token replacement', async () => {
    const { auth, gateway, changeTokenLease } = authFixture('doctor');
    await auth.loginDoctor('staff@example.test','synthetic-password');
    const oldError = vi.mocked(onSnapshot).mock.calls[0][2] as unknown as (error:unknown)=>void;
    const newer = verifiedSession('doctor'); newer.lease.id='new-device';
    gateway.loadSession.mockResolvedValue(newer);
    changeTokenLease('new-device'); await flushAuth();
    gateway.loadSession.mockClear();
    oldError({code:'permission-denied'}); await vi.advanceTimersByTimeAsync(0);
    expect(gateway.loadSession).not.toHaveBeenCalled();
    expect(auth.isAuthenticated).toBe(true);
    expect(gateway.lease()?.id).toBe('new-device');
  });

  it('does not extend inactivity or reset the verified UI on a normal token refresh for the same lease', async () => {
    const { auth, gateway, changeTokenLease } = authFixture('doctor');
    await auth.loginDoctor('staff@example.test','synthetic-password');
    await vi.advanceTimersByTimeAsync(HOUR-1);
    const session=auth.session;
    changeTokenLease('device'); await flushAuth();
    expect(auth.session).toBe(session);
    expect(gateway.loadSession).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(auth.isAuthenticated).toBe(false);
  });

  it('cancels an automatic close that was queued before a newer same-user login arrived', async () => {
    const { auth, gateway, changeTokenLease } = authFixture('doctor');
    await auth.loginDoctor('staff@example.test','synthetic-password');
    let release!: ()=>void;
    (auth as any).transitions = new Promise<void>(done=>{release=done;});
    gateway.loadSession.mockRejectedValueOnce({code:'functions/permission-denied'});
    const oldRefresh=(auth as any).refreshSession(); await flushAuth();
    const newer=verifiedSession('doctor'); newer.lease.id='new-device';
    gateway.loadSession.mockResolvedValue(newer);
    changeTokenLease('new-device');
    release(); await oldRefresh; await flushAuth();
    expect(signOut).not.toHaveBeenCalled();
    expect(gateway.call).not.toHaveBeenCalledWith('touchClinicSession',{close:true});
    expect(auth.isAuthenticated).toBe(true);
    expect(gateway.lease()?.id).toBe('new-device');
  });

  it('still closes when the server rejects the current replacement session', async () => {
    const { auth, gateway, changeTokenLease } = authFixture('doctor');
    await auth.loginDoctor('staff@example.test','synthetic-password');
    gateway.loadSession.mockRejectedValueOnce({code:'functions/permission-denied'});
    changeTokenLease('new-device'); await flushAuth();
    expect(auth.isAuthenticated).toBe(false);
    expect(signOut).toHaveBeenCalledOnce();
  });

  it('does not revoke another tab login during its password-token phase before the clinic token is issued', async () => {
    const { auth, gateway, changeTokenLease } = authFixture('doctor');
    await auth.loginDoctor('staff@example.test','synthetic-password');
    gateway.loadSession.mockClear();
    // The password Firebase token has no clinicSessionId; it is not a
    // rejected clinical session, but the first step of the legitimate login.
    gateway.loadSession.mockRejectedValue({code:'functions/permission-denied'});
    changeTokenLease(''); await flushAuth();
    expect(auth.isAuthenticated).toBe(false);
    expect(gateway.loadSession).not.toHaveBeenCalled();
    expect(gateway.call).not.toHaveBeenCalledWith('touchClinicSession',{close:true});
    expect(signOut).not.toHaveBeenCalled();
    const newer=verifiedSession('doctor'); newer.lease.id='new-device';
    gateway.loadSession.mockResolvedValue(newer);
    changeTokenLease('new-device'); await flushAuth();
    expect(auth.isAuthenticated).toBe(true);
    expect(gateway.lease()?.id).toBe('new-device');
  });
});
