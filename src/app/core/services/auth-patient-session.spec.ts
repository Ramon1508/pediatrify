import { TestBed } from '@angular/core/testing';
import { signInWithCustomToken, signOut } from 'firebase/auth';
import { onSnapshot } from 'firebase/firestore';
import { Subject } from 'rxjs';
import { authFixture, flushAuth, HOUR } from '../../../../security/p01/angular-auth-fixture';

describe('Verified device sessions and one-hour inactivity (P01/P17)', () => {
  beforeEach(() => {
    sessionStorage.clear(); vi.clearAllMocks(); vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2026, 9, 10, 12));
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  });
  afterEach(() => { TestBed.resetTestingModule(); vi.restoreAllMocks(); vi.useRealTimers(); sessionStorage.clear(); });

  it.each(['patient', 'doctor', 'assistant', 'admin'] as const)('expires %s at exactly one hour and revokes its device session', async role => {
    const { auth, router, gateway } = authFixture(role);
    if (role === 'patient') await auth.loginPatient(' Family@Example.Test ', 'synthetic-generated');
    else await auth.loginDoctor(' Staff@Example.Test ', 'synthetic-password');
    await vi.advanceTimersByTimeAsync(HOUR - 1); expect(auth.isAuthenticated).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(auth.session).toBeNull();
    if (role === 'patient') expect(signOut).not.toHaveBeenCalled();
    else expect(signOut).toHaveBeenCalledOnce();
    expect(gateway.call).toHaveBeenCalledWith('touchClinicSession', { close: true });
    expect(router.navigate).toHaveBeenCalledWith([role === 'patient' ? '/patient-login' : '/login']);
    expect(sessionStorage.getItem('pediatrify_activity')).toBeNull();
  });

  it.each(['click', 'keydown', 'mousemove', 'pointerdown', 'touchstart', 'scroll'])('records %s activity without changing the reusable password', async event => {
    const { auth, gateway } = authFixture(); await auth.loginPatient('family@example.test', 'synthetic-generated');
    await vi.advanceTimersByTimeAsync(HOUR - 1); document.dispatchEvent(new Event(event)); await flushAuth();
    await vi.advanceTimersByTimeAsync(HOUR - 1); expect(auth.isPatient).toBe(true);
    expect(gateway.call).toHaveBeenCalledWith('touchClinicSession', {});
    expect(gateway.call.mock.calls.filter(([name]) => name === 'loginClinicPatient')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1); expect(auth.isPatient).toBe(false);
  });

  it('a sleeping-tab clock jump cannot be revived by its first click', async () => {
    const { auth } = authFixture(); await auth.loginPatient('family@example.test', 'synthetic-generated');
    vi.setSystemTime(Date.now() + HOUR); document.dispatchEvent(new Event('click')); await flushAuth();
    expect(auth.session).toBeNull();
  });
  it('a hidden tab does not renew its deadline', async () => {
    const { auth } = authFixture(); await auth.loginPatient('family@example.test', 'synthetic-generated');
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await vi.advanceTimersByTimeAsync(HOUR - 1); document.dispatchEvent(new Event('click'));
    await vi.advanceTimersByTimeAsync(1); expect(auth.session).toBeNull();
  });
  it('never restores a browser profile/password cache as authenticated identity', async () => {
    sessionStorage.setItem('pediatrify_session', JSON.stringify({ type: 'patient', patient: { id: 'forged', otpPassword: 'private-cache' } }));
    const { auth, gateway, restore, router } = authFixture();
    expect(auth.session).toBeNull(); expect(sessionStorage.getItem('pediatrify_session')).toBeNull();
    gateway.loadSession.mockRejectedValue({ code: 'functions/permission-denied' });
    restore({ uid: 'synthetic-auth' }); await flushAuth();
    expect(auth.session).toBeNull(); expect(router.navigate).toHaveBeenCalledWith(['/login']);
  });
  it('staff reload restores only verified authority and matching recent device metadata', async () => {
    sessionStorage.setItem('pediatrify_activity', JSON.stringify({ authUid: 'synthetic-auth', sessionId: 'device', kind: 'staff', lastActivityAt: Date.now()-1000 }));
    const { auth, gateway, restore } = authFixture('doctor'); restore({ uid: 'synthetic-auth' }); await flushAuth();
    expect(gateway.loadSession).toHaveBeenCalledOnce(); expect(auth.currentDoctor?.uid).toBe('doctor');
    expect(signInWithCustomToken).not.toHaveBeenCalled();
  });

  it('returns to login when Firebase signs out while a protected staff page remains open', async () => {
    const diagnostic = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const previousUrl = window.location.href;
    window.history.replaceState(null,'','/app/doctors');
    try {
      const { auth, restore, router, gateway } = authFixture('admin');
      await auth.loginDoctor('admin@example.test','synthetic-password');
      restore(null); await flushAuth();
      expect(auth.session).toBeNull();
      expect(router.navigate).toHaveBeenCalledWith(['/login']);
      expect(gateway.call).not.toHaveBeenCalledWith('touchClinicSession',{close:true});
      expect(diagnostic).toHaveBeenCalledWith('[AuthService] Cierre automático de sesión', { reason: 'firebase:auth-state-cleared' });
    } finally { window.history.replaceState(null,'',previousUrl); }
  });

  it('retries a temporary restore failure without closing the server session or trusting cached identity', async () => {
    const { auth, gateway, restore } = authFixture('doctor');
    gateway.loadSession.mockRejectedValueOnce({code:'functions/internal'});
    restore({uid:'synthetic-auth'}); await flushAuth();
    expect(auth.isAuthenticated).toBe(false);
    expect(signOut).not.toHaveBeenCalled();
    expect(gateway.call).not.toHaveBeenCalledWith('touchClinicSession', {close:true});
    await vi.advanceTimersByTimeAsync(3000);
    expect(auth.isAuthenticated).toBe(true);
    expect(gateway.loadSession).toHaveBeenCalledTimes(2);
  });

  it('cancels a restore retry when a new login starts', async () => {
    const { auth, gateway, restore } = authFixture('doctor');
    gateway.loadSession.mockRejectedValueOnce({code:'functions/unavailable'});
    restore({uid:'synthetic-auth'}); await flushAuth();
    await auth.loginDoctor('staff@example.test','synthetic-password');
    const calls = gateway.loadSession.mock.calls.length;
    await vi.advanceTimersByTimeAsync(3000);
    expect(gateway.loadSession).toHaveBeenCalledTimes(calls);
    expect(auth.isAuthenticated).toBe(true);
  });

  it.each(['doctor','patient'] as const)('applies the renewed %s server deadline without depending on a listener', async role => {
    const { auth, gateway } = authFixture(role);
    if (role === 'doctor') await auth.loginDoctor('staff@example.test','synthetic-password');
    else await auth.loginPatient('family@example.test','synthetic-generated');
    const oldDeadline = gateway.lease()!.expiresAt;
    await vi.advanceTimersByTimeAsync(30_000);
    document.dispatchEvent(new Event('click')); await flushAuth();
    expect(gateway.lease()!.expiresAt).toBe(oldDeadline + 30_000);
  });

  it('ignores a late heartbeat response after logout and a different login', async () => {
    const { auth, gateway } = authFixture('doctor');
    await auth.loginDoctor('staff@example.test','synthetic-password');
    await vi.advanceTimersByTimeAsync(30_000);
    let resolve!: (value: any) => void;
    gateway.call.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    document.dispatchEvent(new Event('click')); await flushAuth();
    await auth.logout();
    await auth.loginDoctor('staff@example.test','synthetic-password');
    const deadline = gateway.lease()!.expiresAt;
    resolve({updated:true,expiresAt:Date.now()+2*HOUR}); await flushAuth();
    expect(gateway.lease()!.expiresAt).toBe(deadline);
  });
  it.each([null, {authUid:'synthetic-auth',sessionId:'previous-tab-device',lastActivityAt:0}])
  ('a tab without matching activity adopts the verified server deadline without revoking it: %j', async metadata => {
    if (metadata) sessionStorage.setItem('pediatrify_activity', JSON.stringify(metadata));
    const { auth, gateway, restore, result } = authFixture('doctor');
    // The server last saw activity 20 minutes ago; restore must not grant a new hour.
    result.lease.expiresAt = Date.now() + HOUR - 20 * 60_000;
    restore({uid:'synthetic-auth'}); await flushAuth();
    expect(auth.isAuthenticated).toBe(true);
    expect(gateway.call).not.toHaveBeenCalledWith('touchClinicSession', {close:true});
    expect(signOut).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(40 * 60_000);
    expect(auth.isAuthenticated).toBe(false);
  });

  it('matching expired tab activity still cannot be renewed by a reload', async () => {
    sessionStorage.setItem('pediatrify_activity', JSON.stringify({authUid:'synthetic-auth',sessionId:'device',lastActivityAt:Date.now()-HOUR}));
    const { auth, restore } = authFixture('doctor');
    restore({uid:'synthetic-auth'}); await flushAuth();
    expect(auth.isAuthenticated).toBe(false);
    expect(signOut).toHaveBeenCalledOnce();
  });
  it('an expired patient restore returns to patient login and never resets the last activity', async () => {
    sessionStorage.setItem('pediatrify_activity', JSON.stringify({ authUid: 'synthetic-auth', sessionId: 'device', kind: 'patient', lastActivityAt: Date.now()-HOUR }));
    const { auth, restore, router } = authFixture(); restore({ uid: 'synthetic-auth' }); await flushAuth();
    expect(auth.session).toBeNull(); expect(router.navigate).toHaveBeenCalledWith(['/patient-login']);
  });
  it('expired backend authority ends a session on resume without extending activity', async () => {
    const { auth, gateway, router } = authFixture(); await auth.loginPatient('family@example.test', 'synthetic-generated');
    gateway.loadSession.mockRejectedValue({ code: 'functions/permission-denied' });
    window.dispatchEvent(new Event('focus')); await flushAuth();
    expect(auth.session).toBeNull(); expect(router.navigate).toHaveBeenCalledWith(['/patient-login']);
  });

  it.each(['functions/internal', 'functions/unavailable', 'functions/deadline-exceeded', 'functions/resource-exhausted'])
  ('does not revoke an active device for a temporary verification failure: %s', async code => {
    const { auth, gateway } = authFixture('doctor');
    await auth.loginDoctor('staff@example.test', 'synthetic-password');
    gateway.loadSession.mockRejectedValueOnce({ code });
    window.dispatchEvent(new Event('focus')); await flushAuth();
    expect(auth.isAuthenticated).toBe(true);
    expect(gateway.call).not.toHaveBeenCalledWith('touchClinicSession', { close: true });
    expect(signOut).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(auth.isAuthenticated).toBe(false);
  });

  it('checks server authority after a Firestore listener error instead of logging out immediately', async () => {
    const { auth, gateway } = authFixture('doctor');
    await auth.loginDoctor('staff@example.test', 'synthetic-password');
    const onError = vi.mocked(onSnapshot).mock.calls[0][2] as unknown as (error: unknown) => void;
    onError({ code: 'permission-denied' });
    await vi.advanceTimersByTimeAsync(0);
    expect(gateway.loadSession).toHaveBeenCalledTimes(2);
    expect(auth.isAuthenticated).toBe(true);
    expect(gateway.call).not.toHaveBeenCalledWith('touchClinicSession', { close: true });
  });

  it('still closes a device when server verification confirms revocation after a listener error', async () => {
    const { auth, gateway } = authFixture('doctor');
    await auth.loginDoctor('staff@example.test', 'synthetic-password');
    gateway.loadSession.mockRejectedValueOnce({ code: 'functions/permission-denied' });
    const onError = vi.mocked(onSnapshot).mock.calls[0][2] as unknown as (error: unknown) => void;
    onError({ code: 'permission-denied' });
    await vi.advanceTimersByTimeAsync(0);
    expect(auth.isAuthenticated).toBe(false);
    expect(signOut).toHaveBeenCalledOnce();
  });

  it('ignores listener errors from a previous account after a new login', async () => {
    const { auth, gateway } = authFixture('doctor');
    await auth.loginDoctor('staff@example.test', 'synthetic-password');
    const oldError = vi.mocked(onSnapshot).mock.calls[0][2] as unknown as (error: unknown) => void;
    await auth.logout();
    await auth.loginDoctor('staff@example.test', 'synthetic-password');
    gateway.loadSession.mockClear();
    oldError({ code: 'permission-denied' });
    await vi.advanceTimersByTimeAsync(0);
    expect(gateway.loadSession).not.toHaveBeenCalled();
    expect(auth.isAuthenticated).toBe(true);
  });
  it('Patient access uses neither Firebase sign-in, Firestore listeners nor persisted browser activity', async () => {
    const store = vi.spyOn(Storage.prototype, 'setItem');
    const { auth, gateway, firebaseAuth } = authFixture();
    const staffIdentity = firebaseAuth.currentUser;
    await auth.loginPatient('family@example.test', 'synthetic-generated');
    expect(auth.isPatient).toBe(true); expect(firebaseAuth.currentUser).toBe(staffIdentity);
    expect(auth.currentUserUid).toBeNull();
    expect(signOut).not.toHaveBeenCalled();
    expect(gateway.openPatient).toHaveBeenCalledOnce();
    expect(signInWithCustomToken).not.toHaveBeenCalled(); expect(onSnapshot).not.toHaveBeenCalled();
    document.dispatchEvent(new Event('click')); await flushAuth();
    expect(store).not.toHaveBeenCalled(); expect(sessionStorage.getItem('pediatrify_activity')).toBeNull();
  });

  it.each(['login', 'verification'] as const)('a failed Patient %s does not sign the Doctor out of another tab', async phase => {
    const { auth, gateway, firebaseAuth } = authFixture();
    const staffIdentity = firebaseAuth.currentUser;
    const failure = { code: phase === 'login' ? 'functions/unauthenticated' : 'functions/unavailable' };
    if (phase === 'login') gateway.call.mockRejectedValueOnce(failure);
    else gateway.loadSession.mockRejectedValueOnce(failure);
    await expect(auth.loginPatient('family@example.test', 'synthetic-generated')).rejects.toBe(failure);
    expect(firebaseAuth.currentUser).toBe(staffIdentity);
    expect(signOut).not.toHaveBeenCalled();
    expect(auth.isAuthenticated).toBe(false);
  });
  it('reload cannot restore the Patient session from a cached browser record', async () => {
    sessionStorage.setItem('pediatrify_activity', JSON.stringify({authUid:'synthetic-auth',sessionId:'device',kind:'patient',lastActivityAt:Date.now()}));
    const {auth, gateway, restore} = authFixture();
    restore(null); await flushAuth();
    expect(auth.session).toBeNull(); expect(gateway.loadSession).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('pediatrify_activity')).toBeNull();
  });
  it('a server revocation closes Patient access while Firebase Auth callbacks do not own its session', async () => {
    const updates = new Subject<never>();
    const {auth, gateway, restore, router} = authFixture();
    gateway.watchPatientSession.mockReturnValue(updates);
    await auth.loginPatient('family@example.test', 'synthetic-generated');
    restore(null); await flushAuth(); expect(auth.isPatient).toBe(true);
    gateway.loadSession.mockRejectedValueOnce({code:'functions/permission-denied'});
    updates.error({code:'functions/permission-denied'}); await flushAuth();
    expect(auth.session).toBeNull(); expect(router.navigate).toHaveBeenCalledWith(['/patient-login']);
  });
});
