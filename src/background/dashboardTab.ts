import { SESSION_KEYS } from '../shared/constants.js';

const DASHBOARD_URL = chrome.runtime.getURL('index.html');

export async function openOrFocusDashboard(): Promise<void> {
  const storedId = await getStoredDashboardTabId();

  if (storedId !== null) {
    try {
      await chrome.tabs.update(storedId, { active: true });
      const tab = await chrome.tabs.get(storedId);
      await chrome.windows.update(tab.windowId, { focused: true });
      return;
    } catch {
      // Tab no longer exists; fall through to open a new one
    }
  }

  const newTab = await chrome.tabs.create({ url: DASHBOARD_URL });
  if (newTab.id !== undefined) {
    await storeDashboardTabId(newTab.id);
  }
}

export async function getStoredDashboardTabId(): Promise<number | null> {
  const data = await chrome.storage.session.get(SESSION_KEYS.DASHBOARD_TAB_ID);
  const id = data[SESSION_KEYS.DASHBOARD_TAB_ID];
  return typeof id === 'number' ? id : null;
}

export async function storeDashboardTabId(tabId: number): Promise<void> {
  await chrome.storage.session.set({ [SESSION_KEYS.DASHBOARD_TAB_ID]: tabId });
}

export async function clearDashboardTabId(): Promise<void> {
  await chrome.storage.session.remove(SESSION_KEYS.DASHBOARD_TAB_ID);
}

export function isDashboardUrl(url: string | undefined): boolean {
  return url === DASHBOARD_URL || url?.startsWith(DASHBOARD_URL) === true;
}
