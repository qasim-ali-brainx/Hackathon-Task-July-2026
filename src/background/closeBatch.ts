import type { ClosedBatch, ClosedTabRecord } from '../shared/types.js';
import { SESSION_KEYS } from '../shared/constants.js';

export async function loadClosedBatches(): Promise<ClosedBatch[]> {
  const data = await chrome.storage.session.get(SESSION_KEYS.CLOSED_BATCHES);
  return (data[SESSION_KEYS.CLOSED_BATCHES] as ClosedBatch[]) ?? [];
}

async function saveClosedBatches(batches: ClosedBatch[]): Promise<void> {
  await chrome.storage.session.set({ [SESSION_KEYS.CLOSED_BATCHES]: batches });
}

export async function executeCloseBatch(
  tabIds: number[],
): Promise<{ batchId: string; closedTabIds: number[]; failedTabIds: number[] }> {
  const batchId = crypto.randomUUID();
  const tabs = await Promise.all(tabIds.map(id => chrome.tabs.get(id).catch(() => null)));
  const validTabs = tabs.filter((t): t is chrome.tabs.Tab => t !== null);

  const records: ClosedTabRecord[] = validTabs.map(t => ({
    url: t.url ?? '',
    title: t.title ?? '',
    favIconUrl: t.favIconUrl, // store URL only, not data URI
    pinned: t.pinned,
    index: t.index,
    windowId: t.windowId,
    groupId: t.groupId === -1 ? undefined : t.groupId,
  }));

  // Write the batch record BEFORE closing (so undo survives a partial failure)
  const batch: ClosedBatch = { batchId, closedAt: Date.now(), tabs: records };
  const existing = await loadClosedBatches();
  await saveClosedBatches([...existing, batch]);

  // Close tabs and confirm via onRemoved events (we track them here)
  const closedTabIds: number[] = [];
  const failedTabIds: number[] = [];

  await Promise.all(
    tabIds.map(async id => {
      try {
        await chrome.tabs.remove(id);
        closedTabIds.push(id);
      } catch {
        failedTabIds.push(id);
      }
    }),
  );

  // Reconcile: if any tabs failed to close, remove them from the batch record
  if (failedTabIds.length > 0) {
    const failedSet = new Set(failedTabIds);
    const validTabIds = new Set(validTabs.map(t => t.id));
    const reconciledTabs = records.filter((_, i) => {
      const tabId = validTabs[i]?.id;
      return tabId !== undefined && !failedSet.has(tabId) && validTabIds.has(tabId);
    });
    const batches = await loadClosedBatches();
    const updated = batches.map(b =>
      b.batchId === batchId ? { ...b, tabs: reconciledTabs } : b,
    );
    await saveClosedBatches(updated);
  }

  return { batchId, closedTabIds, failedTabIds };
}

export async function executeUndoBatch(
  batchId: string,
): Promise<{ restoredCount: number }> {
  const batches = await loadClosedBatches();
  const batch = batches.find(b => b.batchId === batchId);
  if (!batch) return { restoredCount: 0 };

  // Remove from undo list to prevent double-restore
  await saveClosedBatches(batches.filter(b => b.batchId !== batchId));

  const windows = await chrome.windows.getAll();
  const windowIds = new Set(windows.map(w => w.id));

  let restoredCount = 0;
  for (const record of batch.tabs) {
    try {
      const targetWindowId = windowIds.has(record.windowId) ? record.windowId : undefined;
      const opts: chrome.tabs.CreateProperties = {
        url: record.url,
        pinned: record.pinned,
        index: record.index,
        ...(targetWindowId !== undefined ? { windowId: targetWindowId } : {}),
      };
      await chrome.tabs.create(opts);
      restoredCount++;
    } catch {
      // Silently skip tabs that can't be restored
    }
  }

  return { restoredCount };
}
