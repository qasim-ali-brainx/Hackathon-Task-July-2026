import type { TabInfo, ActivityLog, Settings, FilterResult, ProtectedTab, NeverSuggestReason } from './types.js';
import { extractDomain } from './scoring.js';

export function filterNeverSuggest(
  tabs: TabInfo[],
  settings: Settings,
  activityLog: ActivityLog,
  dashboardTabId: number | null,
  now: number,
): FilterResult {
  const eligible: TabInfo[] = [];
  const protected_: ProtectedTab[] = [];

  // Collect the set of active tab IDs across all windows
  const activeTabIds = new Set(tabs.filter(t => t.active).map(t => t.id));

  const gracePeriodMs = settings.gracePeriodMinutes * 60 * 1000;

  for (const tab of tabs) {
    const reason = classify(tab, settings, activityLog, activeTabIds, dashboardTabId, gracePeriodMs, now);
    if (reason !== null) {
      protected_.push({ tab, reason });
    } else {
      eligible.push(tab);
    }
  }

  return { eligible, protected: protected_ };
}

function classify(
  tab: TabInfo,
  settings: Settings,
  activityLog: ActivityLog,
  activeTabIds: Set<number>,
  dashboardTabId: number | null,
  gracePeriodMs: number,
  now: number,
): NeverSuggestReason | null {
  if (tab.incognito) return 'incognito';
  if (tab.id === dashboardTabId) return 'dashboard';
  if (!isHttpUrl(tab.url)) return 'internal';
  if (tab.pinned) return 'pinned';
  if (activeTabIds.has(tab.id)) return 'active';
  if (tab.audible) return 'audible';

  const domain = extractDomain(tab.url);
  if (domain && isWhitelistedDomain(domain, settings.neverSuggestDomains)) {
    return 'whitelisted-domain';
  }

  if (tab.groupId !== undefined && tab.groupId !== -1 && settings.protectedGroupIds.includes(tab.groupId)) {
    return 'protected-group';
  }

  const record = activityLog[String(tab.id)];
  if (record && now - record.openedAt < gracePeriodMs) return 'grace-period';

  return null;
}

function isHttpUrl(url: string): boolean {
  return url.startsWith('http://') || url.startsWith('https://');
}

function isWhitelistedDomain(domain: string, whitelist: string[]): boolean {
  return whitelist.some(w => domain === w || domain.endsWith(`.${w}`));
}
