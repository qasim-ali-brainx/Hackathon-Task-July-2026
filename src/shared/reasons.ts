import type { TabScore, NeverSuggestReason } from './types.js';

const MS_PER_HOUR = 1000 * 60 * 60;
const MS_PER_DAY = MS_PER_HOUR * 24;

export function generateSuggestReason(score: TabScore, idleMs: number): string {
  switch (score.dominantReason) {
    case 'stale': {
      if (idleMs >= MS_PER_DAY) {
        const days = Math.round(idleMs / MS_PER_DAY);
        return `Idle for ${days} day${days !== 1 ? 's' : ''}`;
      }
      const hours = Math.round(idleMs / MS_PER_HOUR);
      return `Idle for ${hours} hour${hours !== 1 ? 's' : ''}`;
    }
    case 'duplicate':
      return 'Duplicate — same page open in another tab';
    case 'irrelevant':
      return 'Rarely-visited domain, opened and untouched';
    default: {
      const _exhaustive: never = score.dominantReason;
      return _exhaustive;
    }
  }
}

export function generateProtectedReason(reason: NeverSuggestReason): string {
  switch (reason) {
    case 'pinned': return 'Pinned';
    case 'active': return 'Currently active';
    case 'audible': return 'Playing audio or video';
    case 'internal': return 'Internal browser page';
    case 'incognito': return 'Incognito window';
    case 'grace-period': return 'Opened recently';
    case 'whitelisted-domain': return 'Protected domain';
    case 'protected-group': return 'Protected tab group';
    case 'unsaved-input': return 'Has unsaved form input';
    case 'dashboard': return 'Tab Hoarder dashboard';
    default: {
      const _exhaustive: never = reason;
      return _exhaustive;
    }
  }
}
