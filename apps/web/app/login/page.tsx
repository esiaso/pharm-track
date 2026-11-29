'use client';

import { useRouter } from 'next/navigation';
import { FormEvent, useEffect, useState } from 'react';
import { IconCheck, Logo } from '../../components/Icons';
import { ssoEnabled } from '../../lib/auth';
import { ROLES, useSession } from '../../lib/session';

const roleLabel = (r: string) => r.charAt(0) + r.slice(1).toLowerCase().replace(/_/g, ' ');

/** Only a path on this site, so the page can't be used to send people elsewhere. */
function safeReturnTo(raw: string | null) {
  return raw && raw.startsWith('/') && !raw.startsWith('//') && !raw.startsWith('/login') ? raw : '/';
}

/**
 * Sign-in page. With SynergyOne SSO configured it starts the OpenID Connect
 * sign-in; without it (development, API on AUTH_MODE=dev-headers) it asks for
 * the user, role, facility and store to act as.
 */
export default function LoginPage() {
  const router = useRouter();
  const { session, status, signIn, signInDev } = useSession();
  const [returnTo, setReturnTo] = useState('/');
  const [sso, setSso] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setReturnTo(safeReturnTo(new URLSearchParams(window.location.search).get('returnTo')));
    setSso(ssoEnabled());
  }, []);

  useEffect(() => {
    if (status === 'ready') router.replace(returnTo);
  }, [status, returnTo, router]);

  const submitDev = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    signInDev({
      userId: String(f.get('userId')).trim(),
      role: String(f.get('role')),
      facilityId: String(f.get('facilityId')).trim(),
      storeId: String(f.get('storeId')).trim(),
    });
  };

  return (
    <div className="login">
      <main className="login-main">
        <div className="login-card">
          <div className="brand"><Logo size={36} /><span>Pharm<b>Track</b></span></div>
          <div>
            <h1>Sign in</h1>
            <p className="muted">
              {sso ? 'Use your SynergyOne account to open the pharmacy module.' : 'Choose who to work as. This is the development sign-in.'}
            </p>
          </div>

          {sso === true && (
            <div className="stack">
              <button className="primary block" disabled={busy} onClick={() => { setBusy(true); signIn(returnTo); }}>
                {busy ? 'Opening SynergyOne…' : 'Sign in with SynergyOne'}
              </button>
              <p className="muted small">You will come back here after signing in. Your roles and facility come from your SynergyOne account.</p>
            </div>
          )}

          {sso === false && (
            <form className="stack login-form" onSubmit={submitDev}>
              <label className="field"><span>User id</span><input name="userId" defaultValue={session.userId} autoComplete="username" required autoFocus /></label>
              <label className="field">
                <span>Role</span>
                <select name="role" defaultValue={session.role}>
                  {ROLES.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
                </select>
              </label>
              <div className="login-pair">
                <label className="field"><span>Facility</span><input name="facilityId" defaultValue={session.facilityId} required /></label>
                <label className="field"><span>Pharmacy store</span><input name="storeId" defaultValue={session.storeId} required /></label>
              </div>
              <button className="primary block">Sign in</button>
              <p className="dev-note small">
                Development mode: the API must run with <code>AUTH_MODE=dev-headers</code>. Set the <code>NEXT_PUBLIC_SSO_*</code> settings to sign in with SynergyOne.
              </p>
            </form>
          )}
        </div>
        <p className="muted small login-foot">PharmTrack · SynergyOne pharmacy module</p>
      </main>

      <aside className="login-aside" aria-hidden="true">
        <div className="login-aside-inner">
          <h2>Pharmacy work, in one place</h2>
          <ul>
            <li><IconCheck />Prescriptions arrive signed from CliniTrack</li>
            <li><IconCheck />Safety checks before every dispense</li>
            <li><IconCheck />Stock from SupplyTrack, billing back to CliniTrack</li>
            <li><IconCheck />Refill reminders by SMS</li>
          </ul>
        </div>
      </aside>
    </div>
  );
}
