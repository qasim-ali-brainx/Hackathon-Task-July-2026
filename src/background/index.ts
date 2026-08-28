// All top-level listeners registered synchronously — required for MV3 service workers.
// Any listener registered inside an async callback stops firing after the first suspend/wake.

import { SCORE_RECOMPUTE_ALARM, DOMAIN_PRUNE_ALARM, RECOMPUTE_INTERVAL_MINUTES } from '../shared/constants.js';
import {
  loadActivityLog,
  saveActivityLog,
  recordTabOpened,
  recordTabActivated,
  recordTabUpdated,
  recordTabRemoved,
  migrateTabId,
  pruneDeadEntries,
} from './activityLog.js';
import {
  loadDomainFrequency,
  saveDomainFrequency,
  recordDomainVisit,
  pruneOldDomains,
} from './domainFrequency.js';
import { openOrFocusDashboard, clearDashboardTabId, getStoredDashboardTabId, isDashboardUrl } from './dashboardTab.js';
import { extractDomain } from '../shared/scoring.js';
import { registerMessageHandler } from './messaging.js';

// ── Toolbar icon click ─────────────────────────────────────────────────────────
chrome.action.onClicked.addListener(() => {
  openOrFocusDashboard().catch(console.error);
});

// ── Tab lifecycle listeners ────────────────────────────────────────────────────
chrome.tabs.onCreated.addListener(tab => {
  if (tab.incognito || tab.id === undefined) return;
  const now = Date.now();
  loadActivityLog().then(async log => {
    recordTabOpened(log, tab.id!, tab.url ?? '', now);
    await saveActivityLog(log);

    const domain = extractDomain(tab.url ?? '');
    if (domain) {
      const freq = await loadDomainFrequency();
      recordDomainVisit(freq, domain, now);
      await saveDomainFrequency(freq);
    }
  }).catch(console.error);
});

chrome.tabs.onActivated.addListener(({ tabId, previousTabId }) => {
  const now = Date.now();
  loadActivityLog().then(async log => {
    recordTabActivated(log, tabId, previousTabId, now);
    await saveActivityLog(log);

    // Record domain visit for the newly activated tab
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab && !tab.incognito && tab.url) {
      const domain = extractDomain(tab.url);
      if (domain) {
        const freq = await loadDomainFrequency();
        recordDomainVisit(freq, domain, now);
        await saveDomainFrequency(freq);
      }
    }
  }).catch(console.error);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (tab.incognito) return;
  if (!changeInfo.url && changeInfo.status !== 'complete') return;
  const now = Date.now();
  loadActivityLog().then(async log => {
    recordTabUpdated(log, tabId, tab.url ?? '', now);
    await saveActivityLog(log);
  }).catch(console.error);
});

chrome.tabs.onRemoved.addListener(async (tabId, { isWindowClosing }) => {
  if (isWindowClosing) return; // Ignore window-level closes for tab tracking purposes

  const dashboardTabId = await getStoredDashboardTabId().catch(() => null);
  if (tabId === dashboardTabId) {
    await clearDashboardTabId().catch(console.error);
  }

  loadActivityLog().then(async log => {
    recordTabRemoved(log, tabId);
    await saveActivityLog(log);
  }).catch(console.error);
});

// Handle tab ID replacement (prerendering / certain navigation types)
chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
  loadActivityLog().then(async log => {
    migrateTabId(log, removedTabId, addedTabId);
    await saveActivityLog(log);
  }).catch(console.error);
});

// ── Alarms ─────────────────────────────────────────────────────────────────────
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === SCORE_RECOMPUTE_ALARM) {
    updateBadge().catch(console.error);
  }
  if (alarm.name === DOMAIN_PRUNE_ALARM) {
    loadDomainFrequency().then(async freq => {
      pruneOldDomains(freq, Date.now());
      await saveDomainFrequency(freq);
    }).catch(console.error);
  }
});

// ── Startup: prune dead tab entries ───────────────────────────────────────────
chrome.runtime.onStartup.addListener(() => {
  pruneOnStartup().catch(console.error);
  ensureAlarms().catch(console.error);
});

chrome.runtime.onInstalled.addListener(() => {
  ensureAlarms().catch(console.error);
});

// ── Message handler ────────────────────────────────────────────────────────────
registerMessageHandler();

// ── Helpers ────────────────────────────────────────────────────────────────────
async function pruneOnStartup(): Promise<void> {
  const [log, allTabs] = await Promise.all([
    loadActivityLog(),
    chrome.tabs.query({}),
  ]);
  const liveTabIds = new Set(allTabs.map(t => t.id).filter((id): id is number => id !== undefined));
  pruneDeadEntries(log, liveTabIds);
  await saveActivityLog(log);
}

async function ensureAlarms(): Promise<void> {
  const existing = await chrome.alarms.getAll();
  const names = new Set(existing.map(a => a.name));

  if (!names.has(SCORE_RECOMPUTE_ALARM)) {
    await chrome.alarms.create(SCORE_RECOMPUTE_ALARM, {
      periodInMinutes: RECOMPUTE_INTERVAL_MINUTES,
    });
  }
  if (!names.has(DOMAIN_PRUNE_ALARM)) {
    await chrome.alarms.create(DOMAIN_PRUNE_ALARM, {
      delayInMinutes: 60,
      periodInMinutes: 24 * 60,
    });
  }
}

async function updateBadge(): Promise<void> {
  try {
    const allTabs = await chrome.tabs.query({});
    // Simple heuristic: tabs idle for >1 day (no lastAccessed check here, just count)
    // In practice, the messaging handler does the real computation
    const count = allTabs.filter(t =>
      !t.incognito && !t.pinned && !t.active && !t.audible &&
      !isDashboardUrl(t.url)
    ).length;

    if (count === 0) {
      await chrome.action.setBadgeText({ text: '' });
    } else {
      await chrome.action.setBadgeText({ text: String(count > 99 ? '99+' : count) });
      await chrome.action.setBadgeBackgroundColor({ color: '#e85d04' });
    }
  } catch {
    // Badge update is non-critical
  }
}
