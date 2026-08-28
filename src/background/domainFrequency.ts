import type { DomainFrequency } from '../shared/types.js';
import { STORAGE_KEYS, DOMAIN_PRUNE_DAYS } from '../shared/constants.js';

export async function loadDomainFrequency(): Promise<DomainFrequency> {
  const data = await chrome.storage.local.get(STORAGE_KEYS.DOMAIN_FREQUENCY);
  return (data[STORAGE_KEYS.DOMAIN_FREQUENCY] as DomainFrequency) ?? {};
}

export async function saveDomainFrequency(freq: DomainFrequency): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.DOMAIN_FREQUENCY]: freq });
}

export function recordDomainVisit(freq: DomainFrequency, domain: string, now: number): void {
  if (!domain) return;
  const existing = freq[domain];
  if (existing) {
    existing.visitCount += 1;
    existing.lastVisit = now;
  } else {
    freq[domain] = { visitCount: 1, lastVisit: now };
  }
}

export function pruneOldDomains(freq: DomainFrequency, now: number): void {
  const cutoff = now - DOMAIN_PRUNE_DAYS * 24 * 60 * 60 * 1000;
  for (const domain of Object.keys(freq)) {
    if (freq[domain].lastVisit < cutoff) {
      delete freq[domain];
    }
  }
}
