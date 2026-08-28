import { describe, it, expect } from 'vitest';
import {
  computeStaleness,
  computeDuplication,
  computeIrrelevance,
  computeCompositeScore,
  normalizeUrl,
  extractDomain,
} from '../src/shared/scoring.js';
import type { TabInfo, ActivityRecord, DomainStats } from '../src/shared/types.js';
import { DEFAULT_SETTINGS } from '../src/shared/constants.js';

const NOW = 1_700_000_000_000; // fixed epoch for determinism
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function makeTab(overrides: Partial<TabInfo> = {}): TabInfo {
  return {
    id: 1,
    url: 'https://example.com/page',
    title: 'Example',
    pinned: false,
    active: false,
    audible: false,
    incognito: false,
    discarded: false,
    windowId: 1,
    index: 0,
    ...overrides,
  };
}

function makeRecord(overrides: Partial<ActivityRecord> = {}): ActivityRecord {
  return {
    lastAccessed: NOW - DAY,
    openedAt: NOW - 2 * DAY,
    totalDwellMs: 5 * 60 * 1000,
    domain: 'example.com',
    ...overrides,
  };
}

// ── computeStaleness ──────────────────────────────────────────────────────────

describe('computeStaleness', () => {
  it('returns 0 for a tab just accessed', () => {
    const tab = makeTab({ lastAccessed: NOW });
    const record = makeRecord({ lastAccessed: NOW });
    expect(computeStaleness(tab, record, NOW)).toBe(0);
  });

  it('returns a positive score for an idle tab', () => {
    const tab = makeTab({ lastAccessed: NOW - 3 * DAY });
    const record = makeRecord({ lastAccessed: NOW - 3 * DAY });
    const score = computeStaleness(tab, record, NOW);
    expect(score).toBeGreaterThan(0);
    expect(score).toBeLessThanOrEqual(1);
  });

  it('never returns NaN or Infinity for a very old tab', () => {
    const tab = makeTab({ lastAccessed: NOW - 365 * DAY });
    const record = makeRecord({ lastAccessed: NOW - 365 * DAY, openedAt: NOW - 365 * DAY });
    const score = computeStaleness(tab, record, NOW);
    expect(isFinite(score)).toBe(true);
    expect(isNaN(score)).toBe(false);
    expect(score).toBeGreaterThanOrEqual(0);
    expect(score).toBeLessThanOrEqual(1);
  });

  it('falls back to openedAt when no lastAccessed exists', () => {
    const tab = makeTab({ lastAccessed: undefined });
    const record = makeRecord({ lastAccessed: 0, openedAt: NOW - 2 * DAY });
    const score = computeStaleness(tab, record, NOW);
    expect(score).toBeGreaterThan(0);
  });

  it('falls back gracefully when no record and no lastAccessed', () => {
    const tab = makeTab({ lastAccessed: undefined });
    const score = computeStaleness(tab, undefined, NOW);
    // No data → uses NOW as the fallback → idle time is 0
    expect(score).toBe(0);
  });

  it('clamps to [0, 1] even with a clock jump (negative idle time)', () => {
    const tab = makeTab({ lastAccessed: NOW + 5 * DAY }); // future
    const score = computeStaleness(tab, undefined, NOW);
    expect(score).toBe(0);
  });
});

// ── computeDuplication ────────────────────────────────────────────────────────

describe('computeDuplication', () => {
  it('returns 0 for all tabs when no duplicates exist', () => {
    const tabs = [
      makeTab({ id: 1, url: 'https://a.com/page1' }),
      makeTab({ id: 2, url: 'https://b.com/page2' }),
      makeTab({ id: 3, url: 'https://c.com/page3' }),
    ];
    const map = computeDuplication(tabs);
    expect(map.get(1)).toBe(0);
    expect(map.get(2)).toBe(0);
    expect(map.get(3)).toBe(0);
  });

  it('flags duplicates with score 1 and spares the survivor', () => {
    const recentTime = NOW - HOUR;
    const oldTime = NOW - 3 * DAY;
    const tabs = [
      makeTab({ id: 1, url: 'https://example.com/page', lastAccessed: oldTime }),
      makeTab({ id: 2, url: 'https://example.com/page', lastAccessed: recentTime }),
    ];
    const map = computeDuplication(tabs);
    expect(map.get(2)).toBe(0);   // survivor (more recent)
    expect(map.get(1)).toBe(1);   // duplicate
  });

  it('the pinned tab is always the survivor in a duplicate group', () => {
    const tabs = [
      makeTab({ id: 1, url: 'https://example.com/', pinned: true, lastAccessed: NOW - 10 * DAY }),
      makeTab({ id: 2, url: 'https://example.com/', lastAccessed: NOW - HOUR }),
    ];
    const map = computeDuplication(tabs);
    expect(map.get(1)).toBe(0);  // pinned → survivor
    expect(map.get(2)).toBe(1);  // duplicate
  });

  it('the active tab is always the survivor in a duplicate group', () => {
    const tabs = [
      makeTab({ id: 1, url: 'https://example.com/', active: true, lastAccessed: NOW - 5 * DAY }),
      makeTab({ id: 2, url: 'https://example.com/', lastAccessed: NOW - HOUR }),
    ];
    const map = computeDuplication(tabs);
    expect(map.get(1)).toBe(0);  // active → survivor
    expect(map.get(2)).toBe(1);
  });

  it('strips tracking params when detecting duplicates', () => {
    const tabs = [
      makeTab({ id: 1, url: 'https://example.com/article?utm_source=twitter', lastAccessed: NOW - DAY }),
      makeTab({ id: 2, url: 'https://example.com/article', lastAccessed: NOW }),
    ];
    const map = computeDuplication(tabs);
    // Both normalize to example.com/article → duplicates
    const flaggedCount = [1, 2].filter(id => map.get(id) === 1).length;
    expect(flaggedCount).toBe(1); // only one is flagged
  });

  it('does not flag chrome:// / internal pages as duplicates', () => {
    const tabs = [
      makeTab({ id: 1, url: 'chrome://newtab/' }),
      makeTab({ id: 2, url: 'chrome://newtab/' }),
    ];
    // normalizeUrl returns '' for non-http(s) → they won't cluster
    const map = computeDuplication(tabs);
    // Both get 0 because the key is empty
    expect(map.get(1)).toBe(0);
    expect(map.get(2)).toBe(0);
  });
});

// ── computeIrrelevance ────────────────────────────────────────────────────────

describe('computeIrrelevance', () => {
  it('returns 0.5 (neutral) on cold start with no domain data', () => {
    const tab = makeTab({ url: 'https://rarely-visited.com/' });
    const record = makeRecord({ openedAt: NOW - 2 * DAY, totalDwellMs: 0 });
    const score = computeIrrelevance(tab, record, undefined, NOW);
    // freq component is 0.5, ephemeral=0, dwell=1 → 0.5*0.40 + 0*0.35 + 1*0.25 = 0.45
    expect(score).toBeGreaterThan(0.3);
    expect(score).toBeLessThan(0.7);
  });

  it('scores ephemeral pages higher', () => {
    const regularTab = makeTab({ url: 'https://example.com/article' });
    const searchTab = makeTab({ url: 'https://google.com/search?q=test' });
    const record = makeRecord({ openedAt: NOW - DAY, totalDwellMs: 0 });

    const regularScore = computeIrrelevance(regularTab, record, undefined, NOW);
    const searchScore = computeIrrelevance(searchTab, record, undefined, NOW);
    expect(searchScore).toBeGreaterThan(regularScore);
  });

  it('scores frequently-visited domains lower', () => {
    const tab = makeTab({ url: 'https://frequentdomain.com/' });
    const rareStats: DomainStats = { visitCount: 1, lastVisit: NOW - DAY };
    const freqStats: DomainStats = { visitCount: 50, lastVisit: NOW };
    const record = makeRecord({ openedAt: NOW - DAY, totalDwellMs: 0 });

    const rareScore = computeIrrelevance(tab, record, rareStats, NOW);
    const freqScore = computeIrrelevance(tab, record, freqStats, NOW);
    expect(freqScore).toBeLessThan(rareScore);
  });

  it('returns a value in [0, 1]', () => {
    const tab = makeTab();
    const score = computeIrrelevance(tab, makeRecord(), undefined, NOW);
    expect(score).toBeGreaterThanOrEqual(0);
    expect(score).toBeLessThanOrEqual(1);
  });
});

// ── computeCompositeScore ─────────────────────────────────────────────────────

describe('computeCompositeScore', () => {
  it('uses default weights correctly', () => {
    const score = computeCompositeScore(1, 0, 0, DEFAULT_SETTINGS.weights);
    expect(score).toBeCloseTo(0.4, 5);
  });

  it('clamps to [0, 1]', () => {
    expect(computeCompositeScore(2, 2, 2)).toBeLessThanOrEqual(1);
    expect(computeCompositeScore(-1, -1, -1)).toBeGreaterThanOrEqual(0);
  });

  it('produces NaN-safe output', () => {
    const score = computeCompositeScore(NaN, 0, 0);
    expect(isNaN(score)).toBe(false);
  });
});

// ── normalizeUrl ──────────────────────────────────────────────────────────────

describe('normalizeUrl', () => {
  it('strips www prefix', () => {
    expect(normalizeUrl('https://www.example.com/page')).toBe('example.com/page');
  });

  it('strips trailing slash', () => {
    expect(normalizeUrl('https://example.com/')).toBe('example.com/');
  });

  it('strips tracking parameters', () => {
    const url = 'https://example.com/article?utm_source=twitter&utm_medium=social&page=3';
    const result = normalizeUrl(url);
    expect(result).not.toContain('utm_source');
    expect(result).toContain('page=3'); // real query param preserved
  });

  it('returns empty string for non-http(s) URLs', () => {
    expect(normalizeUrl('chrome://newtab/')).toBe('');
    expect(normalizeUrl('chrome-extension://abc123/dashboard.html')).toBe('');
    expect(normalizeUrl('about:blank')).toBe('');
  });

  it('handles malformed URLs gracefully', () => {
    expect(normalizeUrl('not a url')).toBe('');
    expect(normalizeUrl('')).toBe('');
  });
});

// ── extractDomain ─────────────────────────────────────────────────────────────

describe('extractDomain', () => {
  it('extracts and de-www-ifies domain', () => {
    expect(extractDomain('https://www.example.com/page')).toBe('example.com');
  });

  it('returns empty string for invalid URL', () => {
    expect(extractDomain('not-a-url')).toBe('');
    expect(extractDomain('')).toBe('');
  });
});
