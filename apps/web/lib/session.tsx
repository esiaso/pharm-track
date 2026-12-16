'use client';

import { createContext, ReactNode, useContext, useEffect, useState } from 'react';
import { ssoEnabled, userManager } from './auth';

/**
 * Who is using the app, and where. Three ways to sign in:
 *
 * - SynergyOne ID (NEXT_PUBLIC_SSO_* set): SynergyOne ID says who signed in and
 *   PharmTrack's staff list (through GET /me) gives the roles and the
 *   facilities the person may work at.
 * - PharmTrack password (the API runs with AUTH_MODE=local): username and
 *   password from the staff list; the person works at the one facility and
 *   pharmacy on their record.
 * - Development (AUTH_MODE=dev-headers): user and role picked by hand.
 */
export interface Session {
  userId: string;
  role: string;
  roles: string[];
  facilityId: string;
  storeId: string;
  /** Bearer token when signed in through SSO or a PharmTrack password. */
  accessToken?: string;
  sso: boolean;
  /** Signed in with a PharmTrack username and password. */
  local?: boolean;
  /** Name from PharmTrack's staff list (SSO and password sign-in). */
  name?: string;
  /** Facilities the staff member may work at; empty = any. */
  facilityIds: string[];
  facilityName?: string | null;
  pharmacyName?: string | null;
}

export type SignInMode = 'sso' | 'local' | 'dev';

export const ROLES = ['PHARMACIST', 'PHARMACY_TECHNICIAN', 'PRESCRIBER', 'STORE_KEEPER', 'FACILITY_ADMIN', 'ADMINISTRATOR'] as const;

/** How a role is shown: ADMINISTRATOR is the system administrator. */
export function roleName(r: string) {
  if (r === 'ADMINISTRATOR') return 'System administrator';
  if (r === 'FACILITY_ADMIN') return 'Facility administrator';
  return r.charAt(0) + r.slice(1).toLowerCase().replace(/_/g, ' ');
}

const DEFAULT: Session = { userId: 'pharmacist-1', role: 'PHARMACIST', roles: ['PHARMACIST'], facilityId: 'FAC-1', storeId: 'STORE-1', sso: false, facilityIds: [] };
const KEY = 'pharmtrack.session';
const TOKEN_KEY = 'pharmtrack.token';
/** Sent by the API client when a password sign-in stops working (expired, password changed, switched off). */
export const SIGNED_OUT_EVENT = 'pharmtrack:signed-out';

type Ctx = {
  /** How this deployment signs people in; null until known. */
  mode: SignInMode | null;
  session: Session;
  setSession: (s: Partial<Session>) => void;
  /** refused: signed in to SynergyOne ID, but PharmTrack will not let this person in (see `problem`). */
  status: 'loading' | 'ready' | 'signed-out' | 'refused';
  problem?: string;
  /** Starts the SynergyOne sign-in, coming back to returnTo afterwards. */
  signIn: (returnTo?: string) => void;
  /** Development sign-in: takes the user, role, facility and store as given. */
  signInDev: (s: Pick<Session, 'userId' | 'role' | 'facilityId' | 'storeId'>) => void;
  /** PharmTrack password sign-in. Resolves to an error message, or null when signed in. */
  signInLocal: (username: string, password: string) => Promise<string | null>;
  /** After a password change: carry on with the new token. */
  replaceToken: (token: string, expiresAt: string) => void;
  signOut: () => void;
};
const SessionCtx = createContext<Ctx>({
  mode: null, session: DEFAULT, setSession: () => {}, status: 'ready', signIn: () => {}, signInDev: () => {},
  signInLocal: async () => null, replaceToken: () => {}, signOut: () => {},
});

/** Read by the API client outside React. */
export let currentSession: Session = DEFAULT;

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setState] = useState<Session>(DEFAULT);
  // 'loading' until the saved session is restored, so no request goes out as the default user.
  const [status, setStatus] = useState<Ctx['status']>('loading');
  const [problem, setProblem] = useState<string | undefined>();
  const [mode, setMode] = useState<SignInMode | null>(null);

  /** Signs in with a PharmTrack token: GET /me gives the person, facility and pharmacy. */
  const applyLocal = async (token: string, facilityId?: string): Promise<string | null> => {
    const me = await whoAmI(token, facilityId);
    if ('problem' in me) return me.problem;
    const next: Session = {
      ...DEFAULT,
      userId: me.userId,
      name: me.name,
      roles: me.roles,
      role: me.roles[0] ?? 'NONE',
      facilityId: me.facilityId ?? '',
      facilityIds: me.facilityIds,
      storeId: me.storeId ?? '',
      facilityName: me.facilityName,
      pharmacyName: me.pharmacyName,
      accessToken: token,
      sso: false,
      local: true,
    };
    currentSession = next;
    setState(next);
    try {
      const { accessToken: _t, ...keep } = next;
      localStorage.setItem(KEY, JSON.stringify(keep));
    } catch {
      /* storage unavailable */
    }
    setProblem(undefined);
    setStatus('ready');
    return null;
  };

  const forgetLocal = () => {
    try {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(KEY);
    } catch {
      /* storage unavailable */
    }
    currentSession = DEFAULT;
    setState(DEFAULT);
    setStatus('signed-out');
  };

  const update = (patch: Partial<Session>) => {
    setState((prev) => {
      const next = { ...prev, ...patch };
      currentSession = next;
      try {
        const { accessToken: _t, ...keep } = next;
        localStorage.setItem(KEY, JSON.stringify(keep));
      } catch {
        /* storage unavailable */
      }
      return next;
    });
  };

  useEffect(() => {
    let saved: Partial<Session> = {};
    try {
      saved = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    } catch {
      /* ignore */
    }
    if (!ssoEnabled()) {
      let live = true;
      const onSignedOut = () => forgetLocal();
      window.addEventListener(SIGNED_OUT_EVENT, onSignedOut);
      void signInModeFromApi().then(async (m) => {
        if (!live) return;
        setMode(m);
        if (m === 'local') {
          let stored: { token?: string; expiresAt?: string } = {};
          try {
            stored = JSON.parse(localStorage.getItem(TOKEN_KEY) ?? '{}');
          } catch {
            /* ignore */
          }
          if (!stored.token || (stored.expiresAt && Date.parse(stored.expiresAt) <= Date.now())) return forgetLocal();
          const problem = await applyLocal(stored.token, saved.facilityId);
          if (problem) forgetLocal();
          return;
        }
        restoreDev();
      });
      return () => {
        live = false;
        window.removeEventListener(SIGNED_OUT_EVENT, onSignedOut);
      };
    }
    setMode('sso');
    function restoreDev() {
      // Nobody has signed in on this browser yet: show the sign-in page.
      if (!saved.userId || !saved.role) {
        setStatus('signed-out');
        return;
      }
      const next = { ...DEFAULT, ...saved, sso: false, local: false, accessToken: undefined };
      next.roles = [next.role];
      currentSession = next;
      setState(next);
      setStatus('ready');
    }
    const um = userManager();
    const apply = async (user: Awaited<ReturnType<typeof um.getUser>>) => {
      if (!user || user.expired) {
        setStatus('signed-out');
        return;
      }
      // SynergyOne ID says who this is; PharmTrack's staff list says what they may do, and where.
      const me = await whoAmI(user.access_token, saved.facilityId);
      if ('problem' in me) {
        setProblem(me.problem);
        setStatus('refused');
        return;
      }
      const next: Session = {
        ...DEFAULT,
        storeId: saved.storeId ?? DEFAULT.storeId,
        facilityId: me.facilityId ?? saved.facilityId ?? DEFAULT.facilityId,
        facilityIds: me.facilityIds,
        userId: me.userId,
        name: me.name,
        roles: me.roles,
        role: me.roles[0] ?? 'NONE',
        accessToken: user.access_token,
        sso: true,
      };
      currentSession = next;
      setState(next);
      setProblem(undefined);
      setStatus('ready');
    };
    void um.getUser().then(apply);
    const loaded = (u: Awaited<ReturnType<typeof um.getUser>>) => void apply(u);
    um.events.addUserLoaded(loaded);
    um.events.addUserSignedOut(() => setStatus('signed-out'));
    return () => um.events.removeUserLoaded(loaded);
  }, []);

  const signIn = (returnTo?: string) =>
    void userManager().signinRedirect({ state: { returnTo: returnTo ?? window.location.pathname + window.location.search } });
  const signInDev: Ctx['signInDev'] = (s) => {
    update({ ...s, roles: [s.role], sso: false, local: false, accessToken: undefined });
    setStatus('ready');
  };
  const signInLocal: Ctx['signInLocal'] = async (username, password) => {
    try {
      const res = await fetch('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username, password }),
        cache: 'no-store',
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) return Array.isArray(body?.message) ? 'Enter your username and password.' : (body?.message ?? `Sign-in failed (${res.status}).`);
      try {
        localStorage.setItem(TOKEN_KEY, JSON.stringify({ token: body.token, expiresAt: body.expiresAt }));
      } catch {
        /* storage unavailable: signed in for this page only */
      }
      return await applyLocal(body.token);
    } catch {
      return 'PharmTrack could not be reached. Try again in a moment.';
    }
  };
  const replaceToken: Ctx['replaceToken'] = (token, expiresAt) => {
    try {
      localStorage.setItem(TOKEN_KEY, JSON.stringify({ token, expiresAt }));
    } catch {
      /* storage unavailable */
    }
    update({ accessToken: token });
  };
  const signOut = () => {
    if (mode === 'local') return forgetLocal();
    if (!ssoEnabled()) {
      try {
        localStorage.removeItem(KEY);
      } catch {
        /* storage unavailable */
      }
      currentSession = DEFAULT;
      setState(DEFAULT);
      setStatus('signed-out');
      return;
    }
    void userManager().signoutRedirect().catch(() => userManager().removeUser().then(() => setStatus('signed-out')));
  };

  currentSession = session;
  return (
    <SessionCtx.Provider value={{ mode, session, setSession: update, status, problem, signIn, signInDev, signInLocal, replaceToken, signOut }}>{children}</SessionCtx.Provider>
  );
}

export const useSession = () => useContext(SessionCtx);

type Me = {
  userId: string;
  name: string;
  roles: string[];
  facilityId: string | null;
  facilityIds: string[];
  storeId?: string | null;
  facilityName?: string | null;
  pharmacyName?: string | null;
};

/** Asks the API how it signs people in (AUTH_MODE): local means PharmTrack passwords. */
async function signInModeFromApi(): Promise<SignInMode> {
  try {
    const res = await fetch('/api/v1/auth/config', { cache: 'no-store' });
    if (res.ok && (await res.json())?.mode === 'local') return 'local';
  } catch {
    /* an older API, or not reachable: the development sign-in */
  }
  return 'dev';
}

/** Asks the API who the token belongs to in PharmTrack. A saved facility the person may no longer use is dropped. */
async function whoAmI(token: string, facilityId?: string): Promise<Me | { problem: string }> {
  const ask = (facility?: string) =>
    fetch('/api/v1/me', { headers: { authorization: `Bearer ${token}`, ...(facility ? { 'x-facility-id': facility } : {}) }, cache: 'no-store' });
  try {
    let res = await ask(facilityId);
    let body = await res.json().catch(() => ({}));
    if (res.status === 403 && body?.error !== 'NOT_LINKED' && facilityId) {
      res = await ask();
      body = await res.json().catch(() => ({}));
    }
    if (res.ok) return body as Me;
    return { problem: body?.message ?? `PharmTrack refused the sign-in (${res.status}).` };
  } catch {
    return { problem: 'PharmTrack could not be reached. Try again in a moment.' };
  }
}

/** True when the user holds any of the roles (administrators hold all). */
export function hasRole(s: Session, ...roles: string[]) {
  return s.roles.includes('ADMINISTRATOR') || roles.some((r) => s.roles.includes(r));
}
