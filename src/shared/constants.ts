import type { Settings } from './types.js';

export const DEFAULT_SETTINGS: Settings = {
  weights: {
    staleness: 0.40,
    duplication: 0.35,
    irrelevance: 0.25,
  },
  suggestThreshold: 0.5,
  gracePeriodMinutes: 10,
  neverSuggestDomains: [
    'chase.com', 'bankofamerica.com', 'wellsfargo.com', 'citi.com',
    'capitalone.com', 'schwab.com', 'fidelity.com', 'vanguard.com',
    'gmail.com', 'mail.google.com', 'outlook.live.com', 'mail.yahoo.com',
    'accounts.google.com', 'login.microsoftonline.com', 'auth0.com',
    'okta.com', 'onelogin.com', 'duo.com',
    'notion.so', 'docs.google.com', 'sheets.google.com', 'slides.google.com',
  ],
  protectedGroupIds: [],
  formInputDetectionEnabled: false,
};

export const EPHEMERAL_URL_PATTERNS: RegExp[] = [
  /google\.[a-z.]+\/search/,
  /bing\.com\/search/,
  /duckduckgo\.com\/\?q=/,
  /translate\.google\./,
  /www\.google\.com\/maps/,
  /^chrome:\/\/newtab/,
  /calculator\./,
  /wolframalpha\.com\/input/,
  /stackoverflow\.com\/questions\/\d+\/[^/]+\/?$/,
];

export const STORAGE_KEYS = {
  ACTIVITY_LOG: 'activityLog',
  DOMAIN_FREQUENCY: 'domainFrequency',
  SETTINGS: 'settings',
} as const;

export const SESSION_KEYS = {
  CLOSED_BATCHES: 'closedBatches',
  DASHBOARD_TAB_ID: 'dashboardTabId',
} as const;

export const DOMAIN_PRUNE_DAYS = 90;
export const SCORE_RECOMPUTE_ALARM = 'score-recompute';
export const DOMAIN_PRUNE_ALARM = 'domain-prune';
export const RECOMPUTE_INTERVAL_MINUTES = 5;
export const WRITE_DEBOUNCE_MS = 500;
