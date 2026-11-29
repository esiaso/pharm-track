/**
 * Product identity (SynergyOne brand framework). Display text only: the same
 * framework as SupplyTrack, with PharmTrack's own name, descriptor and accent.
 */
export const BRAND = {
  product: 'PharmTrack',
  suite: 'SynergyOne',
  company: 'Synergy Informatics Limited',
  descriptor: 'Pharmacy Management System',
  tagline: 'Safe Dispensing. Better Patient Care.',
  suiteTagline: 'Connected Solutions. Smarter Operations.',
  endorsement: 'Part of the SynergyOne Suite',
  /** From the SynergyOne brand framework (docs/branding). */
  colors: { corporateNavy: '#16345B', suiteBlue: '#0B65B9', pharmEmerald: '#047857' },
} as const;
