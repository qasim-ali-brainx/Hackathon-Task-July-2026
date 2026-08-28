import type { TabInfo, ActivityRecord, DomainStats, Settings, TabScore, SuggestReason } from './types.js';
import { DEFAULT_SETTINGS, EPHEMERAL_URL_PATTERNS } from './constants.js';

const MAX_IDLE_HOURS = 30 * 24;
const LOG_CURVE_K = 24; // inflection point in hours

function clamp(v: number, lo = 0, hi = 1): number {
  if (!isFinite(v) || isNaN(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function safeLog(x: number): number {
  return x > 0 ? Math.log(x) : 0;
}

export function computeStaleness(
  tab: TabInfo,
  record: ActivityRecord | undefined,
  now: number,
): number {
  // Prefer our tracked lastAccessed, fallback to Chrome's native field, then openedAt
  const nativeLastAccessed = tab.lastAccessed ?? 0;
  const trackedLastAccessed = record?.lastAccessed ?? 0;
  const openedAt = record?.openedAt ?? now;

  const effectiveLastAccessed = Math.max(nativeLastAccessed, trackedLastAccessed, openedAt);
  const idleMs = Math.max(0, now - effectiveLastAccessed);
  const idleHours = idleMs / (1000 * 60 * 60);

  const numerator = safeLog(1 + idleHours / LOG_CURVE_K);
  const denominator = safeLog(1 + MAX_IDLE_HOURS / LOG_CURVE_K);

  return denominator === 0 ? 0 : clamp(numerator / denominator);
}

export function normalizeUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';

    const host = u.hostname.replace(/^www\./, '');

    const TRACKING_PARAMS = [
      'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
      'fbclid', 'gclid', 'msclkid', '_ga', 'ref', 'source',
    ];
    for (const p of TRACKING_PARAMS) u.searchParams.delete(p);

    const path = u.pathname.replace(/\/$/, '') || '/';
    return `${host}${path}${u.search}`;
  } catch {
    return '';
  }
}

export function extractDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function computeDuplication(tabs: TabInfo[]): Map<number, number> {
  const result = new Map<number, number>();
  const groups = new Map<string, TabInfo[]>();

  for (const tab of tabs) {
    const key = normalizeUrl(tab.url);
    if (!key) { result.set(tab.id, 0); continue; }
    const group = groups.get(key) ?? [];
    group.push(tab);
    groups.set(key, group);
  }

  for (const group of groups.values()) {
    if (group.length <= 1) {
      result.set(group[0].id, 0);
      continue;
    }
    const survivor = pickSurvivor(group);
    for (const tab of group) {
      result.set(tab.id, tab.id === survivor.id ? 0 : 1);
    }
  }

  return result;
}

function pickSurvivor(group: TabInfo[]): TabInfo {
  // Never-suggest tabs take priority as survivor (never flag a pinned/active tab)
  const priority = group.find(t => t.pinned || t.active);
  if (priority) return priority;
  // Otherwise: most recently accessed
  return group.reduce((best, t) =>
    (t.lastAccessed ?? 0) > (best.lastAccessed ?? 0) ? t : best,
  );
}

export function computeIrrelevance(
  tab: TabInfo,
  record: ActivityRecord | undefined,
  domainStats: DomainStats | undefined,
  now: number,
): number {
  // Domain frequency component
  let freqScore: number;
  if (!domainStats || domainStats.visitCount === 0) {
    freqScore = 0.5; // cold-start neutral
  } else {
    freqScore = clamp(1 - safeLog(1 + domainStats.visitCount) / safeLog(21));
  }

  // Ephemeral page pattern component
  const isEphemeral = EPHEMERAL_URL_PATTERNS.some(p => p.test(tab.url));
  const ephemeralScore = isEphemeral ? 0.8 : 0;

  // Dwell-vs-age ratio component
  const openedAt = record?.openedAt ?? now;
  const ageMs = Math.max(0, now - openedAt);
  const dwellMs = record?.totalDwellMs ?? 0;
  let dwellScore: number;
  if (ageMs < 60_000) {
    dwellScore = 0;
  } else {
    const ratio = clamp(dwellMs / ageMs);
    dwellScore = 1 - ratio;
  }

  return clamp(freqScore * 0.40 + ephemeralScore * 0.35 + dwellScore * 0.25);
}

export function computeCompositeScore(
  staleness: number,
  duplication: number,
  irrelevance: number,
  weights = DEFAULT_SETTINGS.weights,
): number {
  return clamp(
    staleness * weights.staleness +
    duplication * weights.duplication +
    irrelevance * weights.irrelevance,
  );
}

export function scoreTabs(
  tabs: TabInfo[],
  activityLog: Record<string, ActivityRecord>,
  domainFrequency: Record<string, DomainStats>,
  settings: Settings,
  now: number,
): Map<number, TabScore> {
  const duplicationMap = computeDuplication(tabs);
  const result = new Map<number, TabScore>();

  for (const tab of tabs) {
    const record = activityLog[String(tab.id)];
    const domain = extractDomain(tab.url);
    const domainStats = domain ? domainFrequency[domain] : undefined;

    const staleness = computeStaleness(tab, record, now);
    const duplication = duplicationMap.get(tab.id) ?? 0;
    const irrelevance = computeIrrelevance(tab, record, domainStats, now);
    const composite = computeCompositeScore(staleness, duplication, irrelevance, settings.weights);

    const ranked: [SuggestReason, number][] = [
      ['stale', staleness * settings.weights.staleness],
      ['duplicate', duplication * settings.weights.duplication],
      ['irrelevant', irrelevance * settings.weights.irrelevance],
    ];
    ranked.sort((a, b) => b[1] - a[1]);

    result.set(tab.id, {
      tabId: tab.id,
      staleness,
      duplication,
      irrelevance,
      composite,
      dominantReason: ranked[0][0],
    });
  }

  return result;
}
