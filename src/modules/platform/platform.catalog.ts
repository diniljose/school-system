/**
 * Built-in list of school modules. The platform admin can rename them, change
 * prices, hide them, or add marketing text — but which API paths / screens a
 * module unlocks is decided here in code (so a typo can't open things up).
 */
export interface ModuleDef {
  key: string;
  name: string;
  description: string;
  icon: string;
  category: 'core' | 'academic' | 'finance' | 'communication' | 'operations' | 'insights';
  /** Always included, can't be removed. */
  core?: boolean;
  defaultPrice: number;
  /** API path prefixes (after /api/v1/) this module unlocks. */
  api: string[];
  /** Only writes are gated (reads stay open because the app shell uses them). */
  writeOnly?: boolean;
  /** Frontend routes this module unlocks. */
  routes: string[];
  highlights: string[];
}

export const MODULE_CATALOG: ModuleDef[] = [
  {
    key: 'core', name: 'School essentials', icon: 'school', category: 'core', core: true, defaultPrice: 29,
    description: 'Students, teachers, parents, classes, subjects, academic years, enrolments, users and roles.',
    api: [], routes: [],
    highlights: ['Unlimited classes & sections', 'Student & staff records', 'Roles & permissions'],
  },
  {
    key: 'attendance', name: 'Attendance', icon: 'check-circle', category: 'academic', defaultPrice: 9,
    description: 'Daily and period attendance with reports for every class.',
    api: ['attendance'], routes: ['/attendance'],
    highlights: ['One-tap marking', 'Monthly reports', 'Absence trends'],
  },
  {
    key: 'exams', name: 'Exams & results', icon: 'book', category: 'academic', defaultPrice: 12,
    description: 'Exam schedules, marks entry, report cards and result analytics.',
    api: ['exams', 'results'], routes: ['/exams', '/results'],
    highlights: ['Report cards', 'Grade analytics', 'Rank lists'],
  },
  {
    key: 'timetable', name: 'Timetable', icon: 'clock', category: 'academic', defaultPrice: 6,
    description: 'Class and teacher timetables without clashes.',
    api: ['timetable'], routes: ['/timetable'],
    highlights: ['Clash-free planning', 'Teacher view', 'Print ready'],
  },
  {
    key: 'fees', name: 'Fees & payments', icon: 'wallet', category: 'finance', defaultPrice: 15,
    description: 'Fee plans, automatic bills, discounts, collection, receipts, day book and insights.',
    api: ['fees', 'fee-activity', 'fee-adjustments', 'fee-analytics', 'fee-collection', 'fee-setup'], routes: ['/fees'],
    highlights: ['Automatic billing', 'One-tap collection', 'Undo mistakes'],
  },
  {
    key: 'notifications', name: 'Messages & notices', icon: 'bell', category: 'communication', defaultPrice: 7,
    description: 'Send notices to any class, group or person and see who read them.',
    api: ['notifications'], routes: ['/notifications'],
    highlights: ['Targeted messages', 'Read tracking', 'Scheduled sending'],
  },
  {
    key: 'events', name: 'Events & calendar', icon: 'calendar', category: 'communication', defaultPrice: 4,
    description: 'School calendar, holidays and events.',
    api: ['events'], routes: ['/events'],
    highlights: ['School calendar', 'Holidays', 'Reminders'],
  },
  {
    key: 'transport', name: 'Transport', icon: 'bus', category: 'operations', defaultPrice: 8,
    description: 'Vehicles, routes, students on each bus and live tracking.',
    api: ['transport'], routes: ['/transport'],
    highlights: ['Routes & stops', 'Bus fees', 'Live tracking'],
  },
  {
    key: 'promotions', name: 'Promotions & transfers', icon: 'trending', category: 'operations', defaultPrice: 5,
    description: 'Move students to the next class at year end, and manage transfers.',
    api: ['promotions', 'transfers'], routes: ['/promotions', '/transfers'],
    highlights: ['Year-end promotion', 'Transfer certificates', 'Bulk moves'],
  },
  {
    key: 'reports', name: 'Reports & activity log', icon: 'reports', category: 'insights', defaultPrice: 6,
    description: 'Ready reports and a full history of who changed what.',
    api: ['reports', 'activity-logs'], routes: ['/reports', '/activity-logs'],
    highlights: ['Exports', 'Audit trail', 'Branded PDFs'],
  },
  {
    key: 'branding', name: 'Branding studio', icon: 'palette', category: 'insights', defaultPrice: 5,
    description: "The school's own colours, logo and look on every screen and report.",
    api: ['branding'], writeOnly: true, routes: ['/settings/branding'],
    highlights: ['Your colours & logo', 'Branded reports', 'Light & dark'],
  },
];

export const CORE_KEY = 'core';
export const ALL_MODULE_KEYS = MODULE_CATALOG.map(m => m.key);

export const DEFAULT_PLANS = [
  {
    key: 'starter', name: 'Starter', tagline: 'For small schools getting organised', sort: 1,
    modules: ['core', 'attendance', 'notifications', 'events'], monthlyPrice: 39, yearlyPrice: 390, maxStudents: 300, highlight: false,
  },
  {
    key: 'growth', name: 'Growth', tagline: 'Everything most schools need', sort: 2,
    modules: ['core', 'attendance', 'exams', 'timetable', 'fees', 'notifications', 'events', 'reports'], monthlyPrice: 79, yearlyPrice: 790, maxStudents: 1500, highlight: true,
  },
  {
    key: 'complete', name: 'Complete', tagline: 'All modules, your brand', sort: 3,
    modules: ALL_MODULE_KEYS, monthlyPrice: 119, yearlyPrice: 1190, maxStudents: 0, highlight: false,
  },
];

export const DEFAULT_SETTINGS = {
  brandName: 'EduCore',
  tagline: 'Software for schools and learners',
  currency: 'USD',
  trialDays: 14,
  trialAllModules: true,
  /** When a free trial ends: false = wait for the owner to decide (extend / choose a plan), true = bill the plan automatically. */
  billAfterTrial: false,
  autoApprove: false,
  yearlyDiscountPercent: 17,
  taxPercent: 0,
  taxLabel: 'Tax',
  invoiceDueDays: 10,
  graceDays: 15,
  autoSuspend: false,
  home: {
    heroBadge: 'Free for 14 days · No card needed',
    heroTitle: 'Your whole school. One happy app.',
    heroSubtitle: 'Attendance, fees, exams and messages — simple enough for everyone.',
    showPricing: true,
    showTuition: true,
    contactEmail: '',
    contactPhone: '',
    footerText: '',
    faq: [
      { q: 'Is it really free to try?', a: 'Yes. Every school gets every feature free for 14 days. No card, no billing details.' },
      { q: 'What happens after the trial?', a: 'Your data stays safe. We talk with you, and you pick only what you need — or ask for more time.' },
      { q: 'Is our data separate from other schools?', a: 'Yes. Every school gets its own private database.' },
      { q: 'Can parents and students use it?', a: 'Yes. Parents and students get their own login to see fees, results, messages and more.' },
    ],
  },
  products: [
    { key: 'school', name: 'School Management', tagline: 'Everything to run a school, in one place', enabled: true },
    { key: 'tuition', name: 'Tuition Marketplace', tagline: 'Find tutors. Learn anything. See real ratings.', enabled: true },
  ],
  tuition: { enabled: true, requireTutorApproval: true, commissionPercent: 0, currency: 'USD' },
};
