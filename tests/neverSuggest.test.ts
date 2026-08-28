import { describe, it, expect } from 'vitest';
import { filterNeverSuggest } from '../src/shared/neverSuggest.js';
import type { TabInfo, ActivityLog, Settings } from '../src/shared/types.js';
import { DEFAULT_SETTINGS } from '../src/shared/constants.js';

const NOW = 1_700_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

function makeTab(overrides: Partial<TabInfo> = {}): TabInfo {
  return {
    id: 1,
    url: 'https://example.com/',
    title: 'Example',
    pinned: false,
    active: false,
    audible: false,
    incognito: false,
    discarded: false,
    windowId: 1,
    groupId: -1,
    index: 0,
    ...overrides,
  };
}

function makeSettings(overrides: Partial<Settings> = {}): Settings {
  return { ...DEFAULT_SETTINGS, ...overrides };
}

const EMPTY_LOG: ActivityLog = {};

describe('filterNeverSuggest', () => {
  it('allows normal eligible tabs through', () => {
    const tab = makeTab({ id: 1 });
    const log: ActivityLog = { '1': { lastAccessed: NOW - DAY, openedAt: NOW - 2 * DAY, totalDwellMs: 0, domain: 'example.com' } };
    const result = filterNeverSuggest([tab], makeSettings(), log, null, NOW);
    expect(result.eligible).toHaveLength(1);
    expect(result.protected).toHaveLength(0);
  });

  it('excludes pinned tabs', () => {
    const tab = makeTab({ id: 1, pinned: true });
    const result = filterNeverSuggest([tab], makeSettings(), EMPTY_LOG, null, NOW);
    expect(result.eligible).toHaveLength(0);
    expect(result.protected[0].reason).toBe('pinned');
  });

  it('excludes active tabs per window', () => {
    const activeTab = makeTab({ id: 1, active: true, windowId: 1 });
    const inactiveTab = makeTab({ id: 2, active: false, windowId: 1 });
    const result = filterNeverSuggest([activeTab, inactiveTab], makeSettings(), EMPTY_LOG, null, NOW);
    expect(result.protected.map(p => p.tab.id)).toContain(1);
    expect(result.eligible.map(t => t.id)).toContain(2);
  });

  it('handles multiple windows — active tab per window is excluded', () => {
    const win1Active = makeTab({ id: 1, active: true, windowId: 1 });
    const win2Active = makeTab({ id: 2, active: true, windowId: 2 });
    const win1Other = makeTab({ id: 3, active: false, windowId: 1 });
    const result = filterNeverSuggest(
      [win1Active, win2Active, win1Other],
      makeSettings(),
      EMPTY_LOG,
      null,
      NOW,
    );
    const protectedIds = result.protected.map(p => p.tab.id);
    expect(protectedIds).toContain(1);
    expect(protectedIds).toContain(2);
    expect(result.eligible.map(t => t.id)).toContain(3);
  });

  it('excludes audible tabs', () => {
    const tab = makeTab({ id: 1, audible: true });
    const result = filterNeverSuggest([tab], makeSettings(), EMPTY_LOG, null, NOW);
    expect(result.protected[0].reason).toBe('audible');
  });

  it('excludes incognito tabs entirely', () => {
    const tab = makeTab({ id: 1, incognito: true });
    const result = filterNeverSuggest([tab], makeSettings(), EMPTY_LOG, null, NOW);
    expect(result.protected[0].reason).toBe('incognito');
  });

  it('excludes internal pages (non-http/https)', () => {
    const chromePage = makeTab({ id: 1, url: 'chrome://settings/' });
    const extPage = makeTab({ id: 2, url: 'chrome-extension://abc/page.html' });
    const result = filterNeverSuggest([chromePage, extPage], makeSettings(), EMPTY_LOG, null, NOW);
    expect(result.protected).toHaveLength(2);
    expect(result.protected.every(p => p.reason === 'internal')).toBe(true);
  });

  it('excludes the dashboard tab itself', () => {
    const dashboardTab = makeTab({ id: 42, url: 'chrome-extension://abc/index.html' });
    const normalTab = makeTab({ id: 1 });
    const result = filterNeverSuggest([dashboardTab, normalTab], makeSettings(), EMPTY_LOG, 42, NOW);
    const protectedIds = result.protected.map(p => p.tab.id);
    expect(protectedIds).toContain(42);
    expect(result.eligible.map(t => t.id)).toContain(1);
  });

  it('excludes whitelisted domains', () => {
    const tab = makeTab({ id: 1, url: 'https://gmail.com/mail/u/0/' });
    const result = filterNeverSuggest([tab], makeSettings(), EMPTY_LOG, null, NOW);
    expect(result.protected[0].reason).toBe('whitelisted-domain');
  });

  it('excludes subdomains of whitelisted domains', () => {
    const tab = makeTab({ id: 1, url: 'https://mail.google.com/mail/u/0/' });
    const settings = makeSettings({ neverSuggestDomains: ['google.com'] });
    const result = filterNeverSuggest([tab], settings, EMPTY_LOG, null, NOW);
    expect(result.protected[0].reason).toBe('whitelisted-domain');
  });

  it('respects the grace period', () => {
    const tab = makeTab({ id: 1 });
    const log: ActivityLog = {
      '1': { lastAccessed: NOW - 2 * 60 * 1000, openedAt: NOW - 5 * 60 * 1000, totalDwellMs: 0, domain: 'example.com' },
    };
    const settings = makeSettings({ gracePeriodMinutes: 10 });
    const result = filterNeverSuggest([tab], settings, log, null, NOW);
    expect(result.protected[0].reason).toBe('grace-period');
  });

  it('excludes protected groups', () => {
    const tab = makeTab({ id: 1, groupId: 7 });
    const log: ActivityLog = {
      '1': { lastAccessed: NOW - DAY, openedAt: NOW - 2 * DAY, totalDwellMs: 0, domain: 'example.com' },
    };
    const settings = makeSettings({ protectedGroupIds: [7] });
    const result = filterNeverSuggest([tab], settings, log, null, NOW);
    expect(result.protected[0].reason).toBe('protected-group');
  });
});
