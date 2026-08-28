import type { Message, Response } from '../shared/messages.js';
import type { Settings, ScoredTab, ProtectedTab, TabInfo } from '../shared/types.js';
import { DEFAULT_SETTINGS, STORAGE_KEYS } from '../shared/constants.js';
import { filterNeverSuggest } from '../shared/neverSuggest.js';
import { scoreTabs } from '../shared/scoring.js';
import { generateSuggestReason, generateProtectedReason } from '../shared/reasons.js';
import { loadActivityLog } from './activityLog.js';
import { loadDomainFrequency } from './domainFrequency.js';
import { getStoredDashboardTabId } from './dashboardTab.js';
import { executeCloseBatch, executeUndoBatch, loadClosedBatches } from './closeBatch.js';

export function registerMessageHandler(): void {
  chrome.runtime.onMessage.addListener(
    (rawMessage: unknown, _sender, sendResponse) => {
      const message = rawMessage as Message;
      handleMessage(message)
        .then(sendResponse)
        .catch((err: unknown) => sendResponse({ type: 'ERROR', message: String(err) }));
      return true; // async response
    },
  );
}

async function loadSettings(): Promise<Settings> {
  const data = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
  const stored = data[STORAGE_KEYS.SETTINGS] as Partial<Settings> | undefined;
  return { ...DEFAULT_SETTINGS, ...stored, weights: { ...DEFAULT_SETTINGS.weights, ...stored?.weights } };
}

async function handleMessage(message: Message): Promise<Response> {
  switch (message.type) {
    case 'GET_TAB_DATA':
      return getTabData();

    case 'CLOSE_BATCH': {
      const result = await executeCloseBatch(message.tabIds);
      return { type: 'BATCH_CLOSED', ...result };
    }

    case 'UNDO_BATCH': {
      const result = await executeUndoBatch(message.batchId);
      return { type: 'BATCH_UNDONE', batchId: message.batchId, restoredCount: result.restoredCount };
    }

    case 'UPDATE_SETTINGS': {
      const current = await loadSettings();
      const updated: Settings = {
        ...current,
        ...message.settings,
        weights: { ...current.weights, ...message.settings.weights },
      };
      await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: updated });
      return { type: 'SETTINGS_UPDATED', settings: updated };
    }

    case 'WHITELIST_DOMAIN': {
      const settings = await loadSettings();
      if (!settings.neverSuggestDomains.includes(message.domain)) {
        settings.neverSuggestDomains = [...settings.neverSuggestDomains, message.domain];
        await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: settings });
      }
      return { type: 'OK' };
    }

    case 'PROTECT_GROUP': {
      const settings = await loadSettings();
      if (!settings.protectedGroupIds.includes(message.groupId)) {
        settings.protectedGroupIds = [...settings.protectedGroupIds, message.groupId];
        await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: settings });
      }
      return { type: 'OK' };
    }

    case 'UNPROTECT_GROUP': {
      const settings = await loadSettings();
      settings.protectedGroupIds = settings.protectedGroupIds.filter(id => id !== message.groupId);
      await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: settings });
      return { type: 'OK' };
    }

    case 'FOCUS_TAB': {
      await chrome.tabs.update(message.tabId, { active: true });
      const tab = await chrome.tabs.get(message.tabId);
      await chrome.windows.update(tab.windowId, { focused: true });
      return { type: 'OK' };
    }

    case 'GET_UNDO_BATCHES': {
      const batches = await loadClosedBatches();
      return { type: 'UNDO_BATCHES', batches };
    }

    default: {
      const _exhaustive: never = message;
      return { type: 'ERROR', message: `Unknown message type: ${JSON.stringify(_exhaustive)}` };
    }
  }
}

async function getTabData(): Promise<Response> {
  const [allChromeTabs, activityLog, domainFrequency, settings, dashboardTabId] =
    await Promise.all([
      chrome.tabs.query({}),
      loadActivityLog(),
      loadDomainFrequency(),
      loadSettings(),
      getStoredDashboardTabId(),
    ]);

  const tabs: TabInfo[] = allChromeTabs
    .filter(t => !t.incognito && t.id !== undefined)
    .map(t => ({
      id: t.id!,
      url: t.url ?? '',
      title: t.title ?? '',
      favIconUrl: t.favIconUrl,
      pinned: t.pinned,
      active: t.active,
      audible: t.audible ?? false,
      incognito: t.incognito,
      discarded: t.discarded ?? false,
      windowId: t.windowId,
      groupId: t.groupId,
      index: t.index,
      lastAccessed: (t as chrome.tabs.Tab & { lastAccessed?: number }).lastAccessed,
    }));

  const now = Date.now();
  const { eligible, protected: protectedTabs } = filterNeverSuggest(
    tabs,
    settings,
    activityLog,
    dashboardTabId,
    now,
  );

  const scoreMap = scoreTabs(eligible, activityLog, domainFrequency, settings, now);

  const scored: ScoredTab[] = eligible.map(tab => {
    const score = scoreMap.get(tab.id)!;
    const record = activityLog[String(tab.id)];
    const lastAccessed = record?.lastAccessed ?? tab.lastAccessed ?? now;
    const idleMs = Math.max(0, now - lastAccessed);
    return {
      tab,
      score,
      reason: generateSuggestReason(score, idleMs),
      suggested: score.composite >= settings.suggestThreshold,
    };
  });

  scored.sort((a, b) => b.score.composite - a.score.composite);

  const protectedResult: ProtectedTab[] = protectedTabs.map(p => ({
    tab: p.tab,
    reason: p.reason,
  }));

  return {
    type: 'TAB_DATA',
    suggested: scored.filter(s => s.suggested),
    all: scored,
    protected: protectedResult,
  };
}
