export interface TabInfo {
  id: number;
  url: string;
  title: string;
  favIconUrl?: string;
  pinned: boolean;
  active: boolean;
  audible: boolean;
  incognito: boolean;
  discarded: boolean;
  windowId: number;
  groupId?: number;
  index: number;
  lastAccessed?: number; // epoch ms, Chrome 121+
}

export interface ActivityRecord {
  lastAccessed: number;
  openedAt: number;
  totalDwellMs: number;
  domain: string;
}

export type ActivityLog = Record<string, ActivityRecord>; // keyed by tabId as string

export interface DomainStats {
  visitCount: number;
  lastVisit: number; // epoch ms
}

export type DomainFrequency = Record<string, DomainStats>; // keyed by domain

export interface Settings {
  weights: {
    staleness: number;
    duplication: number;
    irrelevance: number;
  };
  suggestThreshold: number;
  gracePeriodMinutes: number;
  neverSuggestDomains: string[];
  protectedGroupIds: number[];
  formInputDetectionEnabled: boolean;
}

export interface ClosedBatch {
  batchId: string;
  closedAt: number;
  tabs: ClosedTabRecord[];
}

export interface ClosedTabRecord {
  url: string;
  title: string;
  favIconUrl?: string;
  pinned: boolean;
  index: number;
  windowId: number;
  groupId?: number;
}

export type NeverSuggestReason =
  | 'pinned'
  | 'active'
  | 'audible'
  | 'internal'
  | 'incognito'
  | 'grace-period'
  | 'whitelisted-domain'
  | 'protected-group'
  | 'unsaved-input'
  | 'dashboard';

export type SuggestReason = 'stale' | 'duplicate' | 'irrelevant';

export interface TabScore {
  tabId: number;
  staleness: number;
  duplication: number;
  irrelevance: number;
  composite: number;
  dominantReason: SuggestReason;
}

export interface ScoredTab {
  tab: TabInfo;
  score: TabScore;
  reason: string;
  suggested: boolean;
}

export interface ProtectedTab {
  tab: TabInfo;
  reason: NeverSuggestReason;
}

export interface FilterResult {
  eligible: TabInfo[];
  protected: ProtectedTab[];
}
