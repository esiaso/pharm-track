'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ComponentType, ReactNode, SVGProps, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { hasRole, ROLES, useSession } from '../lib/session';
import {
  IconBook, IconChart, IconChevronDown, IconClose, IconFlask, IconHome, IconMenu, IconMoon, IconPanel, IconPill,
  IconPlug, IconRepeat, IconSearch, IconSettings, IconShield, IconSun, IconUsers, Logo,
} from './Icons';
import { PharmTrackLogo } from './Brand';

type NavItem = { href: string; label: string; icon: ComponentType<SVGProps<SVGSVGElement>>; roles?: string[] };

type NavGroup = { title: string; items: NavItem[] };

/** Sidebar sections. Each one folds away; the choice is remembered on this browser. */
const NAV: NavGroup[] = [
  {
    title: 'Pharmacy',
    items: [
      { href: '/', label: 'Overview', icon: IconHome },
      { href: '/dispensing', label: 'Dispensing', icon: IconPill },
      { href: '/refills', label: 'Refills', icon: IconRepeat },
      { href: '/patients', label: 'Patients', icon: IconUsers },
    ],
  },
  {
    title: 'Medicines',
    items: [
      { href: '/formulary', label: 'Formulary', icon: IconBook },
      { href: '/content', label: 'Clinical content', icon: IconFlask, roles: ['PHARMACIST'] },
    ],
  },
  {
    title: 'Management',
    items: [
      { href: '/reports', label: 'Reports', icon: IconChart, roles: ['PHARMACIST'] },
      { href: '/integrations', label: 'Integrations', icon: IconPlug, roles: ['PHARMACIST'] },
    ],
  },
  {
    title: 'Administration',
    items: [
      { href: '/staff', label: 'Staff', icon: IconUsers, roles: ['ADMINISTRATOR'] },
      { href: '/privacy', label: 'Data protection', icon: IconShield, roles: ['ADMINISTRATOR'] },
      { href: '/settings', label: 'Settings', icon: IconSettings, roles: ['ADMINISTRATOR', 'PHARMACIST'] },
    ],
  },
];
const NAV_KEY = 'pt-nav-open';

const roleLabel = (r: string) => r.toLowerCase().replace(/_/g, ' ');
const isActive = (path: string | null, href: string) => (href === '/' ? path === '/' : !!path?.startsWith(href));

/** Sidebar, top bar and the rounded content panel around every page. */
export function AppShell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => setMenuOpen(false), [path]);
  // The sign-in page and the SSO callback stand on their own, without the menu.
  if (path === '/login' || path?.startsWith('/auth/')) return <>{children}</>;
  return (
    <div className={`shell${collapsed ? ' collapsed' : ''}`}>
      <Sidebar open={menuOpen} onClose={() => setMenuOpen(false)} onCollapse={() => setCollapsed(!collapsed)} />
      {menuOpen && <div className="scrim" onClick={() => setMenuOpen(false)} />}
      <div className="panel">
        <Topbar onMenu={() => setMenuOpen(true)} onExpand={collapsed ? () => setCollapsed(false) : undefined} />
        <main className="content">
          <SessionGate>{children}</SessionGate>
        </main>
      </div>
    </div>
  );
}

function useNav() {
  const { session, status } = useSession();
  if (status !== 'ready') return [];
  return NAV.map((g) => ({ ...g, items: g.items.filter((n) => !n.roles || hasRole(session, ...n.roles)) })).filter((g) => g.items.length);
}

/**
 * Which sidebar sections are unfolded. By default the first section and the one
 * holding the current page; after that, whatever the user chose. Going to a page
 * in a folded section (from search, say) unfolds it.
 */
function useOpenGroups(path: string | null) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  useEffect(() => {
    try {
      setOpen((o) => ({ ...JSON.parse(localStorage.getItem(NAV_KEY) ?? '{}'), ...o }));
    } catch {
      /* storage unavailable */
    }
  }, []);
  const activeGroup = NAV.find((g) => g.items.some((n) => isActive(path, n.href)))?.title;
  // Unfold on moving into another section, but keep a folded section folded across reloads.
  const lastGroup = useRef(activeGroup);
  useEffect(() => {
    if (activeGroup === lastGroup.current) return;
    lastGroup.current = activeGroup;
    if (activeGroup) setOpen((o) => (o[activeGroup] ? o : { ...o, [activeGroup]: true }));
  }, [activeGroup]);
  const isOpen = (title: string) => open[title] ?? (title === NAV[0]!.title || title === activeGroup);
  const toggle = (title: string) =>
    setOpen((o) => {
      const next = { ...o, [title]: !isOpen(title) };
      try { localStorage.setItem(NAV_KEY, JSON.stringify(next)); } catch { /* private mode */ }
      return next;
    });
  return { isOpen, toggle };
}

function Sidebar({ open, onClose, onCollapse }: { open: boolean; onClose: () => void; onCollapse: () => void }) {
  const path = usePathname();
  const groups = useNav();
  const { session, status } = useSession();
  const { isOpen, toggle } = useOpenGroups(path);
  return (
    <aside className={`sidebar${open ? ' open' : ''}`} aria-label="Main navigation">
      <div className="sidebar-head">
        <Link href="/" className="brand" aria-label="PharmTrack home"><PharmTrackLogo size="sm" /></Link>
        <button className="icon-btn ghost hide-mobile" onClick={onCollapse} aria-label="Collapse sidebar"><IconPanel /></button>
        <button className="icon-btn ghost show-mobile" onClick={onClose} aria-label="Close menu"><IconClose /></button>
      </div>
      <nav className="sidebar-nav">
        {groups.map((g) => {
          const hasActive = g.items.some((n) => isActive(path, n.href));
          const expanded = isOpen(g.title);
          const id = `nav-${g.title.toLowerCase()}`;
          return (
            <div key={g.title} className={`nav-group${expanded ? ' open' : ''}`}>
              <button type="button" className="nav-toggle" aria-expanded={expanded} aria-controls={id} onClick={() => toggle(g.title)}>
                <span>{g.title}</span>
                {!expanded && hasActive && <span className="nav-dot" role="img" aria-label="Current page is in this section" />}
                <IconChevronDown width={16} height={16} />
              </button>
              <ul id={id} hidden={!expanded}>
                {g.items.map((n) => (
                  <li key={n.href}>
                    <Link href={n.href} className={`nav-item${isActive(path, n.href) ? ' active' : ''}`} aria-current={isActive(path, n.href) ? 'page' : undefined}>
                      <n.icon /><span>{n.label}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </nav>
      {status === 'ready' && (
        <div className="sidebar-foot">
          <p className="nav-title">Working in</p>
          <p className="foot-store"><strong>{session.storeId}</strong><span>Facility {session.facilityId}</span></p>
        </div>
      )}
    </aside>
  );
}

function Topbar({ onMenu, onExpand }: { onMenu: () => void; onExpand?: () => void }) {
  return (
    <header className="topbar">
      <button className="icon-btn ghost show-mobile" onClick={onMenu} aria-label="Open menu"><IconMenu /></button>
      {onExpand && <button className="icon-btn ghost hide-mobile" onClick={onExpand} aria-label="Expand sidebar"><IconPanel /></button>}
      <Link href="/" className="brand show-mobile"><Logo size={26} /></Link>
      <PageSearch />
      <span className="spacer" />
      <ThemeToggle />
      <UserMenu />
    </header>
  );
}

type Found = { href: string; label: string; detail?: string; icon: ComponentType<SVGProps<SVGSVGElement>> };
type SearchResults = {
  patients: { patientId: string }[];
  prescriptions: { externalId: string; patientId: string; orderId: string | null; status: string }[];
  drugs: { id: string; genericName: string; strength: string; dosageForm: string; hptCode: string }[];
};

/**
 * Jump to a page, a patient or prescription (exact number), or a medicine
 * (part of its name or HPT code). Ctrl/⌘ K focuses it.
 */
function PageSearch() {
  const router = useRouter();
  const groups = useNav();
  const { session } = useSession();
  const [q, setQ] = useState('');
  const [focus, setFocus] = useState(false);
  const [found, setFound] = useState<{ q: string; items: Found[] }>({ q: '', items: [] });
  const ref = useRef<HTMLInputElement>(null);
  const blurTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); ref.current?.focus(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const term = q.trim();
  useEffect(() => {
    if (term.length < 2) return;
    let live = true;
    const t = setTimeout(() => {
      api<SearchResults>(`/search?q=${encodeURIComponent(term)}&facilityId=${encodeURIComponent(session.facilityId)}`)
        .then((r) => {
          if (!live) return;
          setFound({
            q: term,
            items: [
              ...r.patients.map((p) => ({ href: `/patients/${encodeURIComponent(p.patientId)}`, label: `Patient ${p.patientId}`, icon: IconUsers })),
              ...r.prescriptions.map((p) => ({
                href: p.orderId ? `/dispensing/${p.orderId}` : `/patients/${encodeURIComponent(p.patientId)}`,
                label: `Prescription ${p.externalId}`,
                detail: `Patient ${p.patientId}`,
                icon: IconPill,
              })),
              ...r.drugs.map((d) => ({ href: `/formulary/${d.id}`, label: `${d.genericName} ${d.strength}`, detail: `${d.dosageForm.toLowerCase()} · ${d.hptCode}`, icon: IconBook })),
            ],
          });
        })
        .catch(() => { if (live) setFound({ q: term, items: [] }); });
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [term, session.facilityId]);
  const pages: Found[] = groups.flatMap((g) => g.items).filter((n) => n.label.toLowerCase().includes(term.toLowerCase()));
  const items = [...pages, ...(found.q === term ? found.items : [])];
  const searching = term.length >= 2 && found.q !== term;
  const go = (href: string) => { setQ(''); ref.current?.blur(); router.push(href); };
  return (
    <form className="search" role="search" onSubmit={(e) => { e.preventDefault(); if (items[0]) go(items[0].href); }}>
      <IconSearch />
      <input ref={ref} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search pages, patients, medicines…" aria-label="Search"
        onFocus={() => { clearTimeout(blurTimer.current); setFocus(true); }}
        onBlur={() => { blurTimer.current = setTimeout(() => setFocus(false), 150); }} />
      <kbd>⌘ K</kbd>
      {focus && term && (
        <ul className="search-results card">
          {items.length === 0 && <li className="muted small">{searching ? 'Searching…' : `Nothing found for “${term}”. Patients and prescriptions need the full number.`}</li>}
          {items.map((n) => (
            <li key={n.href}>
              <button type="button" onMouseDown={() => go(n.href)}>
                <n.icon />
                <span>{n.label}{n.detail && <span className="muted small"> · {n.detail}</span>}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}

function ThemeToggle() {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const t = document.documentElement.dataset.theme;
    setDark(t ? t === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches);
  }, []);
  const toggle = () => {
    const next = dark ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('pt-theme', next); } catch { /* private mode */ }
    setDark(!dark);
  };
  return (
    <button className="icon-btn" onClick={toggle} aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}>
      {dark ? <IconSun /> : <IconMoon />}
    </button>
  );
}

function UserMenu() {
  const { session, setSession, status, signOut } = useSession();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  if (status !== 'ready') return null;
  const initials = session.userId.replace(/[^a-z0-9]/gi, ' ').trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase() || '?';
  return (
    <div className="user" ref={box}>
      <button className="user-btn" onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="dialog">
        <span className="avatar">{initials}</span>
        <span className="user-text hide-mobile"><strong>{session.name ?? session.userId}</strong><span>{roleLabel(session.role)}</span></span>
        <IconChevronDown className="hide-mobile" />
      </button>
      {open && (
        <form
          className="session-panel card"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            const patch: Record<string, string | string[]> = { facilityId: String(f.get('facilityId')), storeId: String(f.get('storeId')) };
            if (!session.sso) {
              patch.userId = String(f.get('userId'));
              patch.role = String(f.get('role'));
              patch.roles = [String(f.get('role'))];
            }
            setSession(patch);
            setOpen(false);
          }}
        >
          <div className="session-head">
            <span className="avatar lg">{initials}</span>
            <div><strong>{session.name ?? session.userId}</strong><p className="muted small">{roleLabel(session.role)} · {session.storeId}</p></div>
          </div>
          {session.sso ? (
            <p className="small">Signed in through SynergyOne ID as <strong>{session.userId}</strong> ({session.roles.map(roleLabel).join(', ') || 'no PharmTrack role'}). Roles are set by a PharmTrack administrator under Staff.</p>
          ) : (
            <>
              <p className="muted small">Development sign-in. Change who you work as here, or sign out to start again.</p>
              <label>User id<input name="userId" defaultValue={session.userId} required /></label>
              <label>
                Role
                <select name="role" defaultValue={session.role}>
                  {ROLES.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
                </select>
              </label>
            </>
          )}
          {session.facilityIds.length > 0 ? (
            <label>
              Facility
              <select name="facilityId" defaultValue={session.facilityId}>
                {session.facilityIds.map((f) => <option key={f} value={f}>{f}</option>)}
              </select>
            </label>
          ) : (
            <label>Facility<input name="facilityId" defaultValue={session.facilityId} required /></label>
          )}
          <label>Pharmacy store<input name="storeId" defaultValue={session.storeId} required /></label>
          <div className="row">
            <button className="primary">Save</button>
            <button type="button" onClick={signOut}>Sign out</button>
          </div>
        </form>
      )}
    </div>
  );
}

/** Sends anyone who is not signed in to the sign-in page, then back to where they were. */
export function SessionGate({ children }: { children: ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const { status, problem, signOut } = useSession();
  const bare = path === '/login' || !!path?.startsWith('/auth/');
  useEffect(() => {
    if (status !== 'signed-out' || bare) return;
    const here = window.location.pathname + window.location.search;
    router.replace(here === '/' ? '/login' : `/login?returnTo=${encodeURIComponent(here)}`);
  }, [status, bare, router]);
  if (bare) return <>{children}</>;
  if (status === 'refused') {
    return (
      <div className="card stack" role="alert">
        <h2>You can't use PharmTrack yet</h2>
        <p>{problem}</p>
        <div className="row"><button onClick={signOut}>Sign out</button></div>
      </div>
    );
  }
  if (status !== 'ready') return <p className="muted">Loading…</p>;
  return <>{children}</>;
}
