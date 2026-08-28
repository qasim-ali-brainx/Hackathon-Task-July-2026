import type { ScoredTab, ProtectedTab, Settings, ClosedBatch } from './types.js';

export type Message =
  | { type: 'GET_TAB_DATA' }
  | { type: 'CLOSE_BATCH'; tabIds: number[] }
  | { type: 'UNDO_BATCH'; batchId: string }
  | { type: 'UPDATE_SETTINGS'; settings: Partial<Settings> }
  | { type: 'WHITELIST_DOMAIN'; domain: string }
  | { type: 'PROTECT_GROUP'; groupId: number }
  | { type: 'UNPROTECT_GROUP'; groupId: number }
  | { type: 'FOCUS_TAB'; tabId: number }
  | { type: 'GET_UNDO_BATCHES' };

export type Response =
  | {
      type: 'TAB_DATA';
      suggested: ScoredTab[];
      all: ScoredTab[];
      protected: ProtectedTab[];
    }
  | { type: 'BATCH_CLOSED'; batchId: string; closedTabIds: number[]; failedTabIds: number[] }
  | { type: 'BATCH_UNDONE'; batchId: string; restoredCount: number }
  | { type: 'SETTINGS_UPDATED'; settings: Settings }
  | { type: 'UNDO_BATCHES'; batches: ClosedBatch[] }
  | { type: 'OK' }
  | { type: 'ERROR'; message: string };

export function sendMessage(message: Message): Promise<Response> {
  return chrome.runtime.sendMessage(message) as Promise<Response>;
}
