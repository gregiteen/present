/**
 * Canonical single-source brand identity for the web and PWA surface.
 * Decoupled from the underlying CLI binary (`total-recall`) and domain name
 * so workspaces can override branding at runtime via SSSS (`GET/PUT /api/brand`)
 * without rebuilding the frontend bundle.
 */
export interface BrandIdentity {
  id: string;
  wordmark: string;
  displayName: string;
  domain: string;
  cliCommand: string;
  tagline: string;
  assets: {
    lockupDark: string;
    lockupLight: string;
    markDark: string;
    markLight: string;
  };
  theme: {
    surfaceLight: string;
    surfaceDark: string;
    inkLight: string;
    inkDark: string;
    borderLight: string;
    borderDark: string;
  };
}

export const DEFAULT_BRAND: Readonly<BrandIdentity> = {
  id: 'present',
  wordmark: 'present',
  displayName: 'Present',
  domain: 'present.gregiteen.xyz',
  cliCommand: 'present',
  tagline: 'Always in the present — current project decisions, portable SSSS memory, and compiled CLI actions across every coding tool and device.',
  assets: {
    lockupDark: '/brand/present-lockup-dark.svg',
    lockupLight: '/brand/present-lockup-light.svg',
    markDark: '/brand/present-mark-dark.svg',
    markLight: '/brand/present-mark-light.svg',
  },
  theme: {
    surfaceLight: '#ffffff',
    surfaceDark: '#09090b',
    inkLight: '#111113',
    inkDark: '#f4f4f5',
    borderLight: '#e2e8f0',
    borderDark: '#27272a',
  },
};

export const BRAND = DEFAULT_BRAND;

export function resolveBrand(override?: Partial<BrandIdentity> | null): BrandIdentity {
  if (!override || typeof override !== 'object') {
    return {
      ...DEFAULT_BRAND,
      assets: { ...DEFAULT_BRAND.assets },
      theme: { ...DEFAULT_BRAND.theme },
    };
  }
  return {
    ...DEFAULT_BRAND,
    ...override,
    assets: { ...DEFAULT_BRAND.assets, ...(override.assets || {}) },
    theme: { ...DEFAULT_BRAND.theme, ...(override.theme || {}) },
  };
}

export async function fetchRuntimeBrand(brain?: string): Promise<{ brand: BrandIdentity; override: boolean }> {
  try {
    const qs = brain ? `?brain=${encodeURIComponent(brain)}` : '';
    const res = await fetch(`/api/brand${qs}`, { cache: 'no-store' });
    if (!res.ok) return { brand: resolveBrand(null), override: false };
    const data = await res.json();
    return { brand: resolveBrand(data?.brand), override: Boolean(data?.override) };
  } catch {
    return { brand: resolveBrand(null), override: false };
  }
}
