import type { ReactNode } from 'react';
import { BRAND } from '../lib/brand';

/**
 * PharmTrack product mark from the SynergyOne brand framework: a white capsule,
 * one half filled, on the Pharm Emerald tile. Drawn in SVG so it stays sharp
 * and needs no image request; colours come from --pt-accent / --pt-accent-2.
 */
export function PharmTrackMark({ size = 36, title }: { size?: number; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" role={title ? 'img' : undefined} aria-label={title} aria-hidden={title ? undefined : true} focusable="false" className="pt-mark">
      <defs>
        <linearGradient id="pt-tile" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--pt-accent)" />
          <stop offset="1" stopColor="var(--pt-accent-2)" />
        </linearGradient>
      </defs>
      <rect width="40" height="40" rx="10" fill="url(#pt-tile)" />
      <g transform="rotate(-45 20 20)">
        <path d="M20 14.5h-5.5a5.5 5.5 0 0 0 0 11H20z" fill="#fff" />
        <rect x="9" y="14.5" width="22" height="11" rx="5.5" fill="none" stroke="#fff" strokeWidth="2" />
        <path d="M23 18h3" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" strokeOpacity="0.8" />
      </g>
    </svg>
  );
}

/** The eight product tiles of the SynergyOne suite icon, in brand-framework order and colours. */
const SUITE: { color: string; glyph: ReactNode }[] = [
  { color: '#0E7490', glyph: <path d="M12 7v10M7 12h10" /> }, // CliniTrack
  { color: '#16A34A', glyph: <path d="M12 6.5 17 9.2v5.6L12 17.5 7 14.8V9.2zM7 9.2l5 2.8 5-2.8M12 12v5.5" /> }, // SupplyTrack
  { color: '#7C3AED', glyph: <path d="M10 6.5h4M10.7 6.5v4L7.5 16.5a1 1 0 0 0 .9 1.5h7.2a1 1 0 0 0 .9-1.5l-3.2-6v-4" /> }, // LabTrack
  { color: '#D97706', glyph: <><circle cx="9.3" cy="9.5" r="1.9" /><circle cx="14.7" cy="9.5" r="1.9" /><path d="M6 17a3.3 3.3 0 0 1 6.6 0M11.4 17a3.3 3.3 0 0 1 6.6 0" /></> }, // PeopleTrack
  { color: '#2563EB', glyph: <path d="M6.5 7.5h11v7.5h-11zM10 18h4M12 15v3" /> }, // RadTrack
  { color: '#BE185D', glyph: <><ellipse cx="12" cy="8.5" rx="4" ry="1.5" /><path d="M8 8.5v7c0 .8 1.8 1.5 4 1.5s4-.7 4-1.5v-7M8 12c0 .8 1.8 1.5 4 1.5s4-.7 4-1.5" /></> }, // FinTrack
  { color: '#047857', glyph: <g transform="rotate(-45 12 12)"><rect x="6" y="9.3" width="12" height="5.4" rx="2.7" /><path d="M12 9.3h-3.3a2.7 2.7 0 0 0 0 5.4H12z" fill="#fff" /></g> }, // PharmTrack
  { color: '#9F1239', glyph: <path d="M12 6.5c1.4 0 2.4 1 2.4 2.3 0 1.5-1.3 3.2-2.4 4.6-1.1-1.4-2.4-3.1-2.4-4.6 0-1.3 1-2.3 2.4-2.3zM10.7 12 8.3 17.5M13.3 12l2.4 5.5" /> }, // OncoTrack
];

/** SynergyOne suite icon: the eight product tiles, as in the brand framework. */
export function SuiteIcon({ size = 44 }: { size?: number }) {
  return (
    <svg width={size} height={size * 0.6} viewBox="0 0 100 60" aria-hidden="true" focusable="false" className="suite-icon">
      {SUITE.map((t, i) => {
        const x = 2 + (i % 4) * 24.5;
        const y = 2 + Math.floor(i / 4) * 29;
        return (
          <g key={i} transform={`translate(${x} ${y})`}>
            <rect width="22" height="22" rx="5" fill={t.color} />
            <g transform="translate(-1 -1)" fill="none" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              {t.glyph}
            </g>
          </g>
        );
      })}
    </svg>
  );
}

/** "Pharm" in navy (white on dark), "Track" in the PharmTrack colour. */
export function PharmTrackWordmark({ inverse }: { inverse?: boolean }) {
  return <span className={`pt-wordmark${inverse ? ' inverse' : ''}`}>Pharm<span>Track</span></span>;
}

/** "Synergy" plus "One" in Suite Blue. */
export function SynergyOneWordmark({ inverse }: { inverse?: boolean }) {
  return <span className={`s1-wordmark${inverse ? ' inverse' : ''}`}>Synergy<span>One</span></span>;
}

/** Endorsement line the brand framework asks for on sign-in pages. */
export function Endorsement({ inverse }: { inverse?: boolean }) {
  return <span className={`endorsement${inverse ? ' inverse' : ''}`}>Part of the <SynergyOneWordmark inverse={inverse} /> Suite</span>;
}

/** Mark + wordmark, optionally with the endorsement line under it. */
export function PharmTrackLogo({ size = 'md', endorsement }: { size?: 'sm' | 'md' | 'lg'; endorsement?: boolean }) {
  const mark = { sm: 30, md: 36, lg: 52 }[size];
  return (
    <span className={`pt-logo ${size}`}>
      <PharmTrackMark size={mark} title={BRAND.product} />
      <span className="pt-logo-text">
        <PharmTrackWordmark />
        {endorsement && <Endorsement />}
      </span>
    </span>
  );
}
