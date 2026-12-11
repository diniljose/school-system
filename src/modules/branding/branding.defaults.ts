/**
 * Default school experience configuration.
 *
 * Every school starts with the "Aurora Teal" look (the same teal-glass and
 * coral language as the login page). Any field can be overridden per school
 * from the Branding Studio; missing fields always fall back to these values,
 * so older schools without a branding document keep working.
 */
export const DEFAULT_BRANDING = {
  version: 1,
  preset: 'aurora',

  // Identity
  displayName: '',
  tagline: 'Smart school, simply managed',
  logoUrl: '',
  faviconUrl: '',
  loginHeroUrl: '',
  loginWelcome: 'Welcome back',

  // Color
  primary: '#0faaa1',
  accent: '#f28b5b',
  success: '#16a34a',
  warning: '#f59e0b',
  danger: '#e5484d',
  mode: 'system', // light | dark | system
  allowUserMode: true,

  // Typography & shape
  fontFamily: 'Plus Jakarta Sans',
  headingFont: 'Plus Jakarta Sans',
  fontScale: 100, // percent 90 - 115
  radius: 'soft', // sharp | soft | round
  density: 'comfortable', // compact | comfortable | spacious

  // Surfaces & layout
  glass: 60, // 0 - 100 (blur + translucency)
  background: 'aurora', // aurora | mesh | grid | plain
  sidebarStyle: 'glass', // glass | solid | brand
  navLayout: 'sidebar', // sidebar | rail
  animations: true,

  // Productivity
  quickActions: [
    'add-student',
    'mark-attendance',
    'collect-fee',
    'enter-results',
    'send-notice',
    'add-event',
  ],
  hiddenModules: [] as string[],
  defaultPageSize: 25,

  // Reports / printing
  report: {
    showLogo: true,
    headerStyle: 'band', // band | classic | minimal
    footerText: 'This is a computer generated document.',
    signatures: ['Class Teacher', 'Principal'],
    watermark: false,
    showGeneratedOn: true,
    paper: 'A4', // A4 | Letter
  },
};

export type SchoolBranding = typeof DEFAULT_BRANDING;

/** Fields that are safe to expose on the public (pre-login) endpoint. */
export const PUBLIC_BRANDING_FIELDS: (keyof SchoolBranding)[] = [
  'preset',
  'displayName',
  'tagline',
  'logoUrl',
  'faviconUrl',
  'loginHeroUrl',
  'loginWelcome',
  'primary',
  'accent',
  'mode',
  'fontFamily',
  'headingFont',
  'radius',
  'background',
];
