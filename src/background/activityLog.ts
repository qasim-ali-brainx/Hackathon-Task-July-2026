import type { ActivityLog, ActivityRecord } from '../shared/types.js';
import { STORAGE_KEYS } from '../shared/constants.js';
import { extractDomain } from '../shared/scoring.js';

let writeTimer: ReturnType<typeof setTimeout> | null = null;
let pendingLog: ActivityLog | null = null;

export async function loadActivityLog(): Promise<ActivityLog> {
  const data = await chrome.storage.local.get(STORAGE_KEYS.ACTIVITY_LOG);
  return (data[STORAGE_KEYS.ACTIVITY_LOG] as ActivityLog) ?? {};
}

export async function saveActivityLog(log: ActivityLog): Promise<void> {
  pendingLog = log;
  if (writeTimer !== null) return; // debounce
  writeTimer = setTimeout(async () => {
    writeTimer = null;
    if (pendingLog !== null) {
      await chrome.storage.local.set({ [STORAGE_KEYS.ACTIVITY_LOG]: pendingLog });
      pendingLog = null;
    }
  }, 500);
}

export function recordTabOpened(log: ActivityLog, tabId: number, url: string, now: number): void {
  log[String(tabId)] = {
    lastAccessed: now,
    openedAt: now,
    totalDwellMs: 0,
    domain: extractDomain(url),
  };
}

export function recordTabActivated(
  log: ActivityLog,
  tabId: number,
  previousTabId: number | undefined,
  now: number,
): void {
  const record = log[String(tabId)];
  if (record) {
    record.lastAccessed = now;
  }
  // Accumulate dwell on the tab we're leaving
  if (previousTabId !== undefined) {
    const prev = log[String(previousTabId)];
    if (prev && prev.lastAccessed) {
      prev.totalDwellMs += now - prev.lastAccessed;
    }
  }
}

export function recordTabUpdated(log: ActivityLog, tabId: number, url: string, now: number): void {
  const existing = log[String(tabId)];
  if (existing) {
    existing.lastAccessed = now;
    if (url) existing.domain = extractDomain(url);
  } else {
    log[String(tabId)] = {
      lastAccessed: now,
      openedAt: now,
      totalDwellMs: 0,
      domain: extractDomain(url),
    };
  }
}

export function recordTabRemoved(log: ActivityLog, tabId: number): void {
  delete log[String(tabId)];
}

export function migrateTabId(log: ActivityLog, oldTabId: number, newTabId: number): void {
  const record = log[String(oldTabId)];
  if (record) {
    log[String(newTabId)] = record;
    delete log[String(oldTabId)];
  }
}

export function pruneDeadEntries(log: ActivityLog, liveTabIds: Set<number>): void {
  for (const key of Object.keys(log)) {
    if (!liveTabIds.has(Number(key))) {
      delete log[key];
    }
  }
}

export function makeTabRecord(now: number, domain: string): ActivityRecord {
  return { lastAccessed: now, openedAt: now, totalDwellMs: 0, domain };
}
