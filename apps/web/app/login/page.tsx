'use client';

import { useRouter } from 'next/navigation';
import { FormEvent, useEffect, useState } from 'react';
import { PharmTrackLogo, SuiteIcon, SynergyOneWordmark } from '../../components/Brand';
import { IconClipboard, IconRepeat, IconShield } from '../../components/Icons';
import { BRAND } from '../../lib/brand';
import { ssoEnabled } from '../../lib/auth';
import { roleName, ROLES, useSession } from '../../lib/session';

const HIGHLIGHTS = [
  { icon: IconClipboard, text: 'Signed prescriptions straight from CliniTrack' },
  { icon: IconShield, text: 'Allergy, interaction and dose checks before every dispense' },
  { icon: IconRepeat, text: 'Refills, SMS reminders and stock from SupplyTrack' },
];


/** Only a path on this site, so the page can't be used to send people elsewhere. */
function safeReturnTo(raw: string | null) {
  return raw && raw.startsWith('/') && !raw.startsWith('//') && !raw.startsWith('/login') ? raw : '/';
}

/**
 * Sign-in page. With SynergyOne SSO configured it starts the OpenID Connect
 * sign-in; with the API on AUTH_MODE=local it asks for a PharmTrack username
 * and password; otherwise (development, AUTH_MODE=dev-headers) it asks for the
 * user, role, facility and store to act as.
 */
export default function LoginPage() {
  const router = useRouter();
  const { mode, session, status, signIn, signInDev, signInLocal } = useSession();
  const [returnTo, setReturnTo] = useState('/');
  const [sso, setSso] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setReturnTo(safeReturnTo(new URLSearchParams(window.location.search).get('returnTo')));
    setSso(ssoEnabled());
  }, []);

  const submitLocal = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    const problem = await signInLocal(String(f.get('username')).trim(), String(f.get('password')));
    setBusy(false);
    if (problem) setError(problem);
  };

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
      <div className="login-shell">
        <main className="login-main">
          <PharmTrackLogo size="lg" endorsement />
          <div className="login-title">
            <h1>Sign in to {BRAND.product}</h1>
            <p>{BRAND.descriptor}</p>
          </div>

          {sso === true && (
            <div className="stack">
              <button className="primary block" disabled={busy} onClick={() => { setBusy(true); signIn(returnTo); }}>
                {busy ? 'Opening SynergyOne ID…' : 'Sign in with SynergyOne ID'}
              </button>
              <p className="muted small">You will come back here after signing in. Use your SynergyOne ID account. Your PharmTrack roles and facilities are set by an administrator.</p>
            </div>
          )}

          {sso === false && mode === 'local' && (
            <form className="stack login-form" onSubmit={submitLocal}>
              {error && <p className="error" role="alert">{error}</p>}
              <label className="field"><span>Username</span><input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required autoFocus /></label>
              <label className="field"><span>Password</span><input name="password" type="password" autoComplete="current-password" required /></label>
              <button className="primary block" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
              <p className="muted small">Your account is tied to one facility and one pharmacy. Your facility administrator sets it up and can reset your password.</p>
            </form>
          )}

          {sso === false && mode === 'dev' && (
            <form className="stack login-form" onSubmit={submitDev}>
              <label className="field"><span>User id</span><input name="userId" defaultValue={session.userId} autoComplete="username" required autoFocus /></label>
              <label className="field">
                <span>Role</span>
                <select name="role" defaultValue={session.role}>
                  {ROLES.map((r) => <option key={r} value={r}>{roleName(r)}</option>)}
                </select>
              </label>
              <div className="login-pair">
                <label className="field"><span>Facility</span><input name="facilityId" defaultValue={session.facilityId} required /></label>
                <label className="field"><span>Pharmacy store</span><input name="storeId" defaultValue={session.storeId} required /></label>
              </div>
              <button className="primary block">Sign in</button>
              <p className="dev-note small">
                Development sign-in: the API runs with <code>AUTH_MODE=dev-headers</code>. Set <code>AUTH_MODE=local</code> for PharmTrack passwords, or the <code>NEXT_PUBLIC_SSO_*</code> settings to sign in with SynergyOne.
              </p>
            </form>
          )}

          <div className="developed-by">
            <span>Developed by</span>
            {/* The corporate logo is supplied on white: it keeps a white tile in dark mode too. */}
            <span className="corp-tile"><img src="/synergy-informatics-logo.png" alt={BRAND.company} width={115} height={34} /></span>
          </div>
        </main>

        <aside className="login-aside" aria-hidden="true">
          <div className="suite-head">
            <SuiteIcon size={64} />
            <div>
              <SynergyOneWordmark inverse />
              <small>Application Suite</small>
            </div>
          </div>
          <div className="login-pitch">
            <p className="pitch-title">{BRAND.tagline}</p>
            <p className="pitch-text">Dispensing, medication safety and refills for the hospital pharmacy.</p>
            <ul>
              {HIGHLIGHTS.map((h) => (
                <li key={h.text}><span className="pitch-icon"><h.icon width={18} height={18} /></span>{h.text}</li>
              ))}
            </ul>
          </div>
          <p className="suite-tagline">{BRAND.suiteTagline}</p>
        </aside>
      </div>
    </div>
  );
}
