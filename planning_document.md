# Tab Hoarder Cleanup Assistant — Planning Document

Chrome extension that scores open tabs by staleness, duplication, and likely
irrelevance, and lets the user review a suggested cleanup batch before
closing anything.

Decisions confirmed with the user are marked ✅. Everything else is a
recommended default — flag disagreement and we'll revise this doc.

---

## 1. Core Principles (from the task brief)

1. **Suggest, never auto-close.** The extension only ever proposes; the user
   reviews, deselects, and explicitly confirms before any tab closes.
2. **Every suggestion is explained.** One short, human-readable reason per
   tab (e.g. "Idle 6 days", "Duplicate of an open tab").
3. **Undo exists.** Closing a batch must be reversible.
4. **A protected set of tabs is never suggested**, regardless of staleness.

---

## 2. Tech Stack ✅

- **React + TypeScript + Vite** for the dashboard UI.
- **Manifest V3**, background logic in a service worker.
- Unit tests with **Vitest** for the pure scoring/filter functions (these
  have no chrome.* dependency and are the highest-value thing to test).
- No backend, no external network calls — everything lives in
  `chrome.storage` on-device.

## 3. UI Surface ✅

- Extension toolbar icon click → opens (or focuses, if already open) a
  **dedicated full-page dashboard tab** (`dashboard.html`). Rationale:
  reviewing 40+ rows with reasons, sorting, and checkboxes needs real
  screen space, and it shouldn't disappear on an outside click like a
  popup would mid-review.
- The dashboard tab itself is always excluded from its own suggestions.

---

## 4. Architecture

```
┌─────────────────────┐        chrome.runtime messaging        ┌───────────────────────┐
│  Background service  │ <───────────────────────────────────> │   Dashboard (React)   │
│  worker              │                                        │   dashboard.html      │
│                       │                                        │                       │
│  - tab activity log   │                                        │  - table of tabs      │
│  - domain freq. log   │                                        │  - reasons, scores    │
│  - scoring engine     │                                        │  - select/deselect    │
│  - never-suggest      │                                        │  - close batch        │
│    filter pipeline    │                                        │  - undo panel         │
│  - undo batch store   │                                        │  - settings drawer    │
└──────────┬────────────┘                                        └───────────────────────┘
           │
           │ chrome.tabs.* events (onCreated/onActivated/onUpdated/onRemoved)
           ▼
     chrome.storage.local (activity/domain data, settings)
     chrome.storage.session (undo batches — cleared at browser close)
```

Optional (Phase 2+, permission-gated): a minimal **content script** that
only listens for `input`/`change`/`beforeunload` to flag "has unsaved form
input." See §7 for why this is opt-in, not default-on.

### 4.1 Layering & module boundaries (enforced, not just convention)

Three strict layers. Each may only depend "downward" — never sideways or up:

1. **`shared/`** — pure TypeScript. **Zero `chrome.*` imports, zero React imports.** Types, constants, the scoring engine, the never-suggest filter predicates, the reason generator, URL normalization. This is the actual product logic, and the only layer covered by heavy unit testing (Vitest, §13 M2/M3). Rule of thumb: if it can be tested without a browser, it belongs here.
2. **`background/`** — the *only* layer allowed to call `chrome.tabs.*`, `chrome.storage.*`, `chrome.permissions.*`, `chrome.alarms.*`. Owns all persistence and orchestration. Imports from `shared/`; never the reverse. Never imports React.
3. **`dashboard/`** (and any future UI surface — popup, options page, side panel) — the *only* layer allowed to import React. Talks to `background/` exclusively through the typed message contract (§4.4) — it **never calls `chrome.tabs.*` directly**.

Rationale: `shared/` being chrome-free and React-free means the entire
scoring/filtering "brain" is unit-testable in milliseconds with no
browser, and a second UI surface (a compact popup, a side panel) could be
added later as just another client of the same message API — no
duplicated tab-reading or scoring logic. This costs nothing to maintain
and buys real optionality as the extension grows.

### 4.2 Scaling to more tabs (performance)

- **Duplicate detection is O(n)**: group tabs by a normalized-URL hash map, never pairwise-compare every tab against every other — stays cheap at 500+ tabs, not just 40.
- **Dashboard virtualizes rows** once tab count crosses a threshold (~100) instead of rendering every row unconditionally (§12).
- **Background writes are debounced/batched**, not fired per raw tab event, so a bulk session restore of 40+ tabs doesn't trigger 40 synchronous storage writes (§12).
- **Scores are always recomputed on demand from raw signals — never cached as derived state.** Changing a weight, tuning a threshold, or fixing a scoring bug takes effect on the very next dashboard load, with no migration step and no stale cached score to invalidate anywhere.

### 4.3 Scaling the logic itself (adding features later without rewrites)

- Each scoring dimension is an independent pure function sharing one shape: `(tab, context) => number [0,1]`. A fourth dimension later (e.g. a "reading time estimate") means adding one function and one weighted term — the other three are untouched.
- Each never-suggest rule (§6) is a standalone predicate returning a reason-enum value on match, run through a pipeline array. A new rule means appending one predicate, never branching deeper into an existing monolithic filter function.
- Weights, thresholds, grace period, whitelist, protected groups all live in `Settings` (§11) as data, not as hardcoded constants — tuning behavior is a settings change, not a code change or a redeploy.

### 4.4 Message contract (background ↔ UI)

One source of truth for every message shape, defined once in
`shared/messages.ts` as a discriminated union — e.g.:

```ts
type Message =
  | { type: 'GET_TAB_DATA' }
  | { type: 'CLOSE_BATCH'; tabIds: number[] }
  | { type: 'UNDO_BATCH'; batchId: string }
  | { type: 'UPDATE_SETTINGS'; settings: Partial<Settings> }
  | { type: 'WHITELIST_DOMAIN'; domain: string }
  | { type: 'PROTECT_GROUP'; groupId: number };

type Response =
  | { type: 'TAB_DATA'; suggested: ScoredTab[]; all: ScoredTab[]; protectedTabs: ProtectedTab[] }
  | { type: 'BATCH_CLOSED'; batchId: string; closedTabIds: number[]; failedTabIds: number[] }
  | { type: 'ERROR'; message: string };
```

Any future UI surface is just another sender of `Message` / receiver of
`Response` — it never needs its own copy of tab-reading or scoring logic.
Exhaustiveness-checked (§4.5) so a new variant that isn't handled
somewhere is a compile error, not a silent runtime gap.

### 4.5 Coding rules

**TypeScript**
- `strict: true` in `tsconfig.json` (`strictNullChecks`, `noImplicitAny`, etc.) — no exceptions. No `// @ts-ignore` without an inline comment explaining why.
- No `any`. If a `chrome.*` type is genuinely awkward, model it with a narrow local interface rather than widening to `any`.
- Discriminated unions — not string enums plus separate payload objects — for message/response types (§4.4) and the never-suggest reason (§6/§12), exhaustiveness-checked with `switch` + a `never` default arm so an unhandled new variant fails the build everywhere it matters.

**Linting & formatting**
- ESLint (`@typescript-eslint`) + Prettier, enforced in a pre-commit hook or CI check — not left to manual discipline.
- An import-boundary lint rule (e.g. `import/no-restricted-paths` or `eslint-plugin-boundaries`) that fails the build if `shared/` imports `chrome.*` or React, or if `dashboard/` imports `chrome.*` directly instead of going through the messaging client. This turns §4.1's layering from a convention into a build-time guarantee.

**Testing**
- Every function added to `shared/` ships with unit tests *before* being wired into `background/` or `dashboard/` — not just for the initial build (§13 M2/M3), but as a standing rule for any future scoring/filter change.
- `shared/` tests never mock `chrome.tabs`/`chrome.storage`. If a test needs to mock a chrome API, that's a signal the logic under test belongs in `background/`, not `shared/`.

**Error handling**
- Every `chrome.*` call in `background/` that can reject is wrapped and logged, never left as an unhandled promise rejection — an uncaught rejection inside a service worker can silently kill it, breaking every listener until the next wake event.
- Failures degrade locally and gracefully: a failed favicon fetch shows a placeholder, one failed tab-close inside a batch doesn't abort the rest of the batch (§12), a missing/revoked optional permission disables just that one never-suggest rule rather than breaking the extension.

**Manifest V3 conventions**
- All event listeners (`chrome.tabs.on*`, `chrome.runtime.on*`, `chrome.alarms.on*`) are registered synchronously at the top level of `background/index.ts` — never inside an `async` function or a `.then()`, or they silently stop firing after the first service-worker suspend/wake cycle (§12).
- No reliance on module-level mutable state surviving across events — the service worker can be killed and restarted at any point. Anything that must persist goes to `chrome.storage`, never a plain in-memory variable.

**React (dashboard)**
- Function components + hooks only, no class components.
- Selection state lives in exactly one place (a single context/hook, matching `state/selection.ts` in §13's structure) and is passed down — never duplicated per view. This is what makes "shared selection across views" (§9) correct by construction instead of by careful bookkeeping.
- Never `dangerouslySetInnerHTML` on tab-provided content (titles, URLs) — render as plain text and let React's default escaping do the work. This rule exists specifically so it isn't "conveniently" bypassed later for some rendering shortcut.

**Naming & structure**
- One responsibility per file — a file that both reads a `chrome.*` API and contains scoring math violates §4.1 and should be split.
- Reason-enum values, message types, and storage keys are a single shared vocabulary defined once in `shared/` and imported everywhere — never re-typed as ad hoc string literals at each call site.

---

## 5. Scoring Model

Every eligible tab (i.e. one that survived the never-suggest filter, §6)
gets a composite score in `[0, 1]`:

```
score = w_staleness   * staleness_score
      + w_duplication * duplication_score
      + w_irrelevance * irrelevance_score

defaults: w_staleness = 0.40, w_duplication = 0.35, w_irrelevance = 0.25
```

Tabs above a threshold (default `0.5`) or the top-N (whichever the user
prefers in settings) are pre-checked as "suggested" in the dashboard —
but nothing closes until the user confirms.

### 5.1 Staleness

- Primary signal: `tab.lastAccessed` (Chrome 121+ exposes this natively).
- Fallback for older Chrome / tabs restored from a previous session: the
  background worker maintains its own `lastAccessed` map, updated on
  `chrome.tabs.onActivated` and `onUpdated`, persisted to
  `chrome.storage.local` so it survives service-worker suspension.
- Normalize idle time on a log curve (idle time compresses at the high
  end — the difference between 3 and 4 days matters more than between 20
  and 21) rather than a linear scale.

### 5.2 Duplication

- Normalize each tab's URL: strip protocol, `www.`, trailing slash,
  tracking query params (`utm_*`, `fbclid`, etc.), and fragment.
- Group tabs by normalized URL. Any group with >1 tab: all but the most
  recently accessed tab in the group score `duplication = 1.0`; the
  survivor scores `0`.
- **Stretch goal (not MVP):** fuzzy near-duplicate detection (e.g. two
  different Google search result pages for the same query, or the same
  article opened via two different query-param variants) via title
  similarity. Flag as future work, not blocking v1.

### 5.3 Irrelevance

Composite of cheap heuristics (no ML, no network calls):

- **Domain visit frequency**: background worker tracks a running
  count of activations per domain. Tabs on domains the user rarely
  revisits score higher.
- **Ephemeral-page patterns**: a small built-in list of URL patterns that
  are typically "one-off lookups" (search result pages, translation
  tools, calculators, `chrome://newtab`) score higher when combined with
  low recent engagement.
- **Dwell-vs-age ratio**: a tab opened long ago but only ever focused for
  a few seconds, never revisited since, scores higher than a tab that's
  been read/scrolled repeatedly.

### 5.4 Reason string generation

For each suggested tab, pick the single highest-contributing factor and
render one line:

- `"Idle for 6 days"`
- `"Duplicate — same page open in another tab"`
- `"Rarely-visited domain, opened 3 days ago and untouched since"`

Keep it to one factor even when several apply — the point is scannability
across 40 rows, not a full breakdown (full breakdown can be a hover
tooltip).

---

## 6. Never-Suggest Rules ✅ (confirmed)

| Rule | Why |
|---|---|
| **Pinned tabs** | Pinning is an explicit "keep this" signal from the user. |
| **Currently active tab** (per window) | Never suggest closing what the user is looking at right now. |
| **Tabs playing audio/video** (`tab.audible`) | Music, meetings, videos in progress — closing would be actively disruptive, not just annoying. |
| **Tabs with unsaved form input** (best-effort) | Closing would destroy user data (a half-written email, a long form). Detected via a permission-gated content script — see §7. |

### Additional exclusions recommended for v1 (please confirm or reject)

- **The dashboard tab itself** — trivially, can't suggest closing the tool you're using.
- **`chrome://`, `chrome-extension://`, and other non-http(s) internal pages** — not really "tab hoarding" in the sense this tool targets, and we can't read useful metadata (title staleness, dedup) from them reliably.
- **Grace period**: tabs opened within the last N minutes (default 10) are never suggested, even if every other signal says "irrelevant" — avoids flagging something the user just opened.
- **Incognito windows** ✅: excluded entirely. Reading incognito tab data requires the user to explicitly grant "allow in incognito," which most users have off by default, and it raises the privacy bar for the whole extension. The extension never requests that permission.
- **Last remaining tab in a window**: don't silently exclude, but flag it (e.g. a warning badge) since closing it closes the whole window.

### Domain whitelist ✅

- Ships with a small **default list** of common sensitive categories
  (e.g. major banking/finance domains, email/webmail, common SSO/identity
  providers). This is a starting point, not a claim of completeness.
- Fully **user-editable** in the settings drawer: add or remove any
  domain, in addition to the inline "never suggest this domain again"
  action available directly on a row in the dashboard (§9).
- Whitelisted domains are filtered out before scoring even runs — they
  never appear as suggested, never show a reason badge.

### Tab groups (recommendation — adopting unless you object)

- **Don't auto-protect an entire Chrome tab group.** A group is often
  exactly where hoarded tabs accumulate (a "read later" group from three
  weeks ago is a prime cleanup target, not something to shield by
  default).
- Instead: surface group membership as context, not protection —
  - Dashboard can **group rows by tab group** (already listed as a group-by option in §9), so the user sees "these 5 suggested tabs are all in your 'Research' group" before deciding.
  - Add a **"protect this group"** action next to "never suggest this domain," symmetric with the domain whitelist — opt-in, per-group, user-driven, not a blanket default.
- This keeps the never-suggest rule set to signals we're confident about (§6 table) rather than assuming grouping always means "keep."

---

## 7. Permissions & Privacy Trade-offs

| Feature | Permission needed | Note |
|---|---|---|
| Tab metadata (pinned, audible, lastAccessed, url, title) | `tabs` | No host permission required — this is just tab metadata. |
| Persisting activity/undo data | `storage` | Local only, never leaves the device. |
| Unsaved-form-input detection | `content_scripts` matching `<all_urls>` (or `scripting` + `optional_host_permissions`) | **This is a broad, privacy-sensitive permission.** Recommend making it an **opt-in toggle in settings**, requested at runtime via `chrome.permissions.request`, defaulting **off**. If the user doesn't grant it, that never-suggest rule silently degrades to "skip this check" rather than blocking the feature. |

This keeps the default install to the minimal `tabs` + `storage`
footprint, and only asks for the sensitive permission if the user
specifically wants that protection.

---

## 8. Undo Design ✅

- **Session-persistent undo list** using `chrome.storage.session` (cleared
  automatically at browser close — matches "no time pressure, but not
  meant to survive restarts").
- Each "close batch" action logs: `{ batchId, closedAt, tabs: [{ url, title, favIconUrl, pinned, index, windowId, groupId? }] }`.
- Dashboard shows a persistent "Undo last cleanup" affordance plus a
  small history list of prior batches this session, each individually
  undoable (whole batch or a single tab within it).
- Restoring re-creates tabs via `chrome.tabs.create`; if the original
  `windowId` no longer exists, restore into a new window rather than
  failing silently.

---

## 9. Dashboard UX Sketch

### Cleanup scope ✅

- The algorithm's suggestions are a **starting point, not a ceiling**.
  The user can select and close **any closeable tab**, not only the ones
  the scoring engine flagged — the dashboard doubles as a general
  "review everything and pick what to close" tool.
- **Never-suggest tabs are the one exception**: pinned / active / audible
  / protected-domain / protected-group tabs are shown for transparency
  but their checkbox is **disabled**, with a tooltip explaining why. If
  someone genuinely wants to close a pinned tab or one playing audio,
  that's a deliberate action better taken via Chrome's own tab close
  button — routing it through a bulk "cleanup" action would undercut the
  reason the rule exists (§6).

### View switcher

A segmented control at the top of the dashboard switches between three
views of the **same underlying tab list**:

- **Suggested** (default view) — only algorithm-flagged tabs, pre-checked, sorted by score descending. The fast path: open, glance, close.
- **All Tabs** — every open tab (suggested + not-suggested + protected), for anyone who wants to browse and hand-pick beyond what was flagged. Suggested tabs are still pre-checked here too.
- **Protected** — read-only list of everything excluded and why (lock icon + reason, e.g. "Pinned", "Playing audio", "Protected domain"), with the per-row "unprotect this domain/group" action living here.

**Selection state is shared across views**, not per-view — it's a single
set of selected tab IDs in the dashboard's state, not three independent
lists. Checking a tab in "All Tabs," then switching to "Suggested," must
not silently drop that selection.

- **Header**: total open tabs, count suggested, quick stats.
- **Controls**: sort (score / last active / domain), group by
  (window / duplicate cluster / domain), text filter.
- **Row**: checkbox (pre-checked if suggested; disabled + locked if
  never-suggest) · favicon · title · domain · reason badge · last-active
  (relative time) · "focus tab" action · "never suggest this domain
  again" / "protect this group" action.
- **Footer**: total selected count **across all views** (not just the
  currently visible one), "Close N tabs" (primary action, no extra
  confirmation modal needed since review-and-select *is* the
  confirmation step), "Undo last cleanup" once a batch exists.
- **Settings drawer**: scoring weight sliders, domain whitelist editor,
  grace-period minutes, opt-in toggle for form-input detection permission.

---

## 10. Step-by-Step User Experience Flow

This walks through exactly what happens, in order, from install to undo.
No step involves a small popup dialog — per §3, the review surface is
always the full dashboard tab.

**0. Always running, quietly, in the background**
   The background service worker is alive independent of any user
   action. From the moment the extension is installed, it listens to
   `chrome.tabs` events (`onCreated`, `onActivated`, `onUpdated`,
   `onRemoved`) and updates the `ActivityLog` / `DomainFrequency` records
   in `chrome.storage.local` (§11 schema). No scoring happens yet at this
   stage — this is just data collection. Nothing is shown to the user.

**1. Toolbar icon reflects state (optional, small touch)**
   The extension icon shows a badge with the current count of tabs that
   *would* be suggested, recomputed periodically (e.g. every few minutes
   via `chrome.alarms`, not on every single tab event — cheap enough to
   not matter, but no need to recompute on every keystroke either). This
   gives a passive "hey, you've accumulated 14 stale tabs" signal without
   requiring a click.

**2. User clicks the toolbar icon**
   The background worker:
   - Runs `chrome.tabs.query({})` to get every open tab across all
     normal (non-incognito) windows.
   - Runs the never-suggest filter pipeline (§6) to mark exclusions.
   - Runs the scoring engine (§5) on the remaining eligible tabs.
   - Checks if a dashboard tab is already open (tracked by a stored tab
     ID); if so, focuses it and pushes fresh data; otherwise opens a new
     `dashboard.html` tab and sends the computed data once it signals
     ready.

**3. Dashboard renders**
   - Header: "47 tabs open · 18 suggested for cleanup."
   - Opens on the **Suggested** view (§9 view switcher): pre-checked,
     sorted by score descending, each row showing its one-line reason.
   - User can switch to **All Tabs** to hand-pick beyond what was
     flagged, or **Protected** to see exactly what's excluded and why
     (lock icon + reason) — selection carries over across all three
     views (§9), and the footer's "Close N tabs" always reflects the
     true total selected, not just what the current view shows.

**4. User reviews**
   - Reads the reason per suggested row.
   - **Deselects** anything they actually want to keep (unchecks the box
     — the tab is simply left alone, no other side effect).
   - Can optionally switch to **All Tabs** and **check additional tabs**
     the algorithm didn't flag — never-suggest tabs stay locked (§9)
     even in this view.
   - Can click a row's favicon/title to **jump to and focus that tab** in
     its window to double check content before deciding, without leaving
     the dashboard.
   - Can use inline **"never suggest this domain"** / **"protect this
     group"** actions directly from a row — takes effect immediately for
     this and future runs.

**5. User confirms**
   - Clicks **"Close 18 tabs"** (button label reflects live selection
     count). Because the review-and-select step *is* the confirmation,
     there's no second "Are you sure?" modal — that would be redundant
     friction on top of a deliberate checkbox selection.

**6. Cleanup executes**
   - Background worker calls `chrome.tabs.remove` for each selected tab.
   - Writes a `ClosedBatch` record to `chrome.storage.session` (§11),
     capturing enough to fully restore each tab.
   - Dashboard immediately removes those rows and shows a persistent
     banner: **"18 tabs closed — Undo"**.

**7. Undo (available any time this browser session)**
   - Clicking **Undo** re-creates every tab in that batch via
     `chrome.tabs.create` (restoring pinned state and best-effort
     position; a new window if the original was closed), removes the
     banner, and the rows reappear in the dashboard — now freshly
     active, so they won't be immediately re-suggested.
   - A small history list keeps prior batches from this session
     undoable individually, not just the most recent one.

**8. Dashboard stays live while open**
   - If the user manually closes or opens tabs elsewhere while the
     dashboard tab is still open, it listens for those same
     `chrome.tabs` events and updates the list live rather than showing
     stale data.

### Cold-start behavior (first install, no history yet)

- `tab.lastAccessed` (native Chrome field, §5.1) already has real values
  for existing tabs even on first run, so staleness scoring works
  immediately — no warm-up period needed for that signal.
- `DomainFrequency` starts empty. The irrelevance sub-score should treat
  "no data yet" as neutral (e.g. `0.5`, not `1.0`) rather than flagging
  every domain as irrelevant on day one purely for lack of history —
  frequency-based irrelevance should only sharpen as real usage data
  accumulates over the following days.

---

## 11. Storage Schema (draft)

```ts
// chrome.storage.local
interface ActivityRecord {
  lastAccessed: number;      // epoch ms
  openedAt: number;
  domain: string;
}
type ActivityLog = Record<string /* tabId */, ActivityRecord>;

interface DomainStats {
  visitCount: number;
  lastVisit: number;
}
type DomainFrequency = Record<string /* domain */, DomainStats>;

interface Settings {
  weights: { staleness: number; duplication: number; irrelevance: number };
  suggestThreshold: number;
  gracePeriodMinutes: number;
  neverSuggestDomains: string[];
  formInputDetectionEnabled: boolean; // gated by optional permission
}

// chrome.storage.session
interface ClosedBatch {
  batchId: string;
  closedAt: number;
  tabs: Array<{
    url: string; title: string; favIconUrl?: string;
    pinned: boolean; index: number; windowId: number; groupId?: number;
  }>;
}
```

---

## 12. Edge Cases & Reliability Considerations

Compiled while stress-testing the design against real Chrome behavior,
not just the happy path. Each Milestone (§13) should be checked against
the relevant items here before being called done — §13's QA milestone
explicitly re-walks this whole list.

### Tab lifecycle & Chrome API quirks

- **Discarded (memory-saved) tabs**: `tab.discarded === true` tabs still expose title/url/favIcon metadata even though content is unloaded — score using metadata only, never assume the tab is "empty" or skip it.
- **`chrome.tabs.onReplaced`**: Chrome sometimes swaps a tab's ID under the hood (prerendering, some navigations) without a matching `onRemoved`/`onCreated` pair. Must migrate the `ActivityLog` entry from the old tabId to the new one, or staleness history is silently lost and the tab looks "brand new."
- **TabId reuse after restart**: tab IDs are not stable across browser restarts. On `chrome.runtime.onStartup`, prune any `ActivityLog` entries keyed by tabIds that no longer exist — otherwise storage grows unbounded with dead entries indefinitely.
- **Window-closing vs. single-tab-closing**: `onRemoved` fires with `{isWindowClosing: true}` when an entire window closes. Don't treat that as a meaningful per-tab signal for tracking purposes (it says nothing about that tab's own staleness/relevance).
- **Tab group IDs are session-ephemeral**: a "protect this group" preference keyed by `groupId` won't survive a browser restart (Chrome reassigns the ID). Document as a known v1 limitation — group protection lasts the session; matching by group title for cross-restart persistence is a possible follow-up.
- **Bulk session restore** ("continue where you left off") fires a burst of `onCreated` events for dozens of tabs at once. Debounce badge/score recomputation instead of recalculating on every single event.
- **MV3 service worker suspension**: the worker can be killed after ~30s idle. All top-level event listeners must be registered synchronously at the top of the script (not inside an async callback), or they silently stop firing after the first suspend/wake cycle — a classic, easy-to-miss MV3 bug.

### Scoring & duplicate-detection pitfalls

- **Over-aggressive URL normalization**: strip only a narrow, known-safe param blocklist (`utm_*`, `fbclid`, `gclid`, etc.) when detecting duplicates — many SPAs encode real state in the query string (e.g. `?page=3`), and treating those as duplicates would suggest closing a genuinely different page.
- **`chrome://newtab` / blank tabs**: several simultaneously-open blank new-tab pages would otherwise cluster as "duplicates of each other." These are routed through the internal-pages exclusion (§6), never through the duplication scorer.
- **Duplicate survivor selection**: if a duplicate group contains a pinned or active tab, that one is always the survivor (never flagged) regardless of recency — never-suggest rules outrank the duplication heuristic.
- **Never-accessed tabs**: a tab opened via "open in new tab" that the user never actually switched to has no meaningful `lastAccessed`. Fall back to `openedAt` so staleness is measured from creation time instead of leaving it `undefined`/`NaN`.
- **Clock/overflow safety**: clamp all time-delta math to `>= 0` and confirm the log-curve normalization can't produce `NaN`/`Infinity` for a tab open for months or a system clock jump.

### Storage & data integrity

- **Unbounded log growth**: periodically prune `ActivityLog` (tabIds no longer open) and `DomainFrequency` (domains unvisited for 90+ days), or `chrome.storage.local` grows indefinitely on a long-lived profile.
- **`chrome.storage.session` quota** (1MB by default): don't store full favicon data URIs inside `ClosedBatch` records — store the favicon *URL* only (Chrome re-fetches favicons automatically on restore). A handful of large batches with embedded data URIs could exhaust session storage.
- **Write-before-close ordering**: write the `ClosedBatch` record *before* calling `chrome.tabs.remove`, not after — if the browser crashes or the worker is killed mid-batch, the undo record must still reflect what was intended, reconciled against what actually closed (next point).
- **`chrome.tabs.remove` isn't guaranteed to succeed per tab**: a tab with an unhandled `beforeunload` (unsaved input the opt-in detector missed, or permission wasn't granted) can trigger Chrome's native "Leave site?" prompt, which the user can cancel. The batch-close flow must confirm actual `onRemoved` events per tabId rather than assuming success from calling `remove()`, and reconcile the undo log to only what truly closed.
- **Don't log organic closures as our own batches**: if the user manually closes a tab via its own × button while the dashboard happens to be open, the row should disappear from the live view but must **not** be appended to the `ClosedBatch` undo log — only tool-initiated bulk closes are undoable through this mechanism.

### Concurrency & multi-window/multi-dashboard

- **Per-window active tab**: "never suggest the active tab" must be computed per window (`chrome.tabs.query({active: true})` across *all* windows), not just the single globally-focused window — otherwise the active tab in a background window gets flagged.
- **Double-dashboard race**: rapid double-clicks on the toolbar icon before the first dashboard tab finishes loading must not spawn two dashboard tabs — query for an existing `dashboard.html` tab rather than trusting a possibly-stale stored tab ID.
- **Stale dashboard-tab-ID tracking**: if the user manually closes the dashboard tab, the stored "current dashboard tab" reference must be invalidated (via `onRemoved`) so the next icon click opens a fresh one instead of trying to focus a tab that no longer exists.

### Permissions

- **Runtime permission revocation**: the user can revoke the optional form-input-detection host permission anytime from `chrome://extensions`. Listen for `chrome.permissions.onRemoved` and flip the setting off gracefully rather than erroring on the next injection attempt.
- **Injection-restricted pages**: content scripts can't run on `chrome://` pages, the Chrome Web Store, or some enterprise-locked sites — checks for unsaved form input there must fail silently, not throw.

### UI robustness

- **Large tab counts**: a profile with 150–200+ tabs needs a virtualized/paginated table, not a naive render of every row, to stay responsive.
- **Disruptive live re-sorting**: if tabs open/close elsewhere while the user is mid-review, patch rows in/out without a jarring full re-sort while a checkbox interaction is in progress — don't yank a row out from under the cursor between reading a reason and clicking its checkbox.
- **Empty state**: zero eligible suggestions needs a clear, friendly "nothing stale right now" state, not a blank table.
- **Text overflow**: long titles/URLs truncate with ellipsis and show full text on hover, so the table layout doesn't break.
- **Favicon load failures**: fall back to a generic icon rather than a broken image.

---

## 13. Milestones

This is the implementation roadmap: 10 milestones (M0–M9), each independently
buildable and verifiable. **This section defines *what* each milestone
delivers and *how we'll know it's done — not how to build it.** Actual
implementation prompts get written one at a time, per milestone, when we
get there, referencing the relevant milestone here so context doesn't
need to be re-derived each time.

Each milestone below lists: **Goal**, **Deliverables**, **Out of scope**
(explicitly deferred, to stop scope creep during that milestone's work),
**Depends on**, and **Done when** (verifiable acceptance criteria).

### Reference: proposed project structure

Milestones below refer to these paths. Adjust as needed once scaffolding
is underway, but it's the intended shape:

```
tab-hoarder-cleanup/
├─ manifest.json
├─ src/
│  ├─ background/
│  │  ├─ index.ts            # entry; ALL top-level listeners registered synchronously
│  │  ├─ activityLog.ts       # ActivityLog read/write/prune, onReplaced migration
│  │  ├─ domainFrequency.ts
│  │  ├─ neverSuggest.ts      # exclusion filter pipeline
│  │  ├─ scoring.ts           # pure staleness/duplication/irrelevance/composite
│  │  ├─ reasons.ts           # one-line reason generator
│  │  ├─ closeBatch.ts        # close execution + undo batch logic
│  │  ├─ messaging.ts         # runtime.onMessage router
│  │  └─ dashboardTab.ts      # open/focus dashboard tab helper
│  ├─ dashboard/
│  │  ├─ dashboard.html
│  │  ├─ main.tsx
│  │  ├─ App.tsx
│  │  ├─ components/
│  │  │  ├─ ViewSwitcher.tsx
│  │  │  ├─ TabTable.tsx
│  │  │  ├─ TabRow.tsx
│  │  │  ├─ Footer.tsx
│  │  │  ├─ UndoBanner.tsx
│  │  │  └─ SettingsDrawer.tsx
│  │  ├─ hooks/useTabData.ts
│  │  └─ state/selection.ts
│  └─ shared/
│     ├─ types.ts             # ActivityRecord, Settings, ClosedBatch, etc. (§11)
│     ├─ constants.ts
│     └─ storage.ts           # typed chrome.storage wrappers
├─ tests/scoring.test.ts
├─ icons/
├─ vite.config.ts
└─ package.json
```

---

### M0 — Project Scaffold & Tooling

**Goal**: A loadable, buildable MV3 skeleton with correct wiring — no feature logic yet.

**Deliverables**
- Vite + React + TS project producing separate bundles for the background service worker and `dashboard.html`.
- `manifest.json` with minimal permissions (`tabs`, `storage`), toolbar `action` with **no** `default_popup` (per §3 — the icon click is handled in the background to open the dashboard tab).
- Background entry with a placeholder `chrome.action.onClicked` listener that opens/focuses `dashboard.html`.
- Dashboard entry rendering a placeholder page.
- `package.json` scripts: `dev`, `build`, `test`.
- README section: how to build and load unpacked in `chrome://extensions`.

**Out of scope**: tracking, scoring, real UI.

**Depends on**: nothing.

**Done when**
- `npm run build` produces a `dist/` that loads as an unpacked extension with no console errors.
- Clicking the toolbar icon opens exactly one dashboard tab; clicking again focuses the existing one instead of opening a duplicate (basic version of the §12 double-dashboard guard).

---

### M1 — Background Tracking Engine

**Goal**: Continuously and reliably capture tab activity, independent of any UI, surviving service-worker suspension and browser restarts.

**Deliverables**
- Typed `ActivityLog` / `DomainFrequency` storage wrappers (§11 schema) in `shared/storage.ts`.
- Listeners for `onCreated`, `onActivated`, `onUpdated`, `onRemoved`, `onReplaced` — all registered synchronously at top level (§12 MV3 pitfall).
- `onReplaced` tabId-migration logic (§12).
- `onStartup` pruning of dead tabId entries; periodic pruning (via `chrome.alarms`) of `DomainFrequency` entries unvisited 90+ days.
- Fallback last-accessed tracking for when `tab.lastAccessed` isn't available/trustworthy.
- Debounced writes so a burst of events (bulk session restore) doesn't hammer storage.

**Out of scope**: scoring, UI, never-suggest logic — pure signal collection only.

**Depends on**: M0.

**Done when**
- Opening/closing/switching tabs visibly updates storage (verified via the service worker inspector / storage viewer in `chrome://extensions`).
- Restarting the browser doesn't crash and doesn't leak unbounded entries — `ActivityLog` reflects only currently-open tabs shortly after startup.
- Opening 20 tabs at once (simulated bulk restore) doesn't cause an obvious storage-write spike.

---

### M2 — Scoring Engine (pure functions)

**Goal**: Deterministic, unit-tested scoring logic with **zero chrome.\* dependency**, developed and verified in isolation.

**Deliverables**
- `staleness(tab, activityRecord, now)` — log-curve normalized `[0,1]`.
- `duplication(tabs[])` — conservative URL normalization (narrow param blocklist, §12), survivor selection always favoring pinned/active tabs.
- `irrelevance(tab, domainStats, now)` — domain frequency (neutral default on cold start, §10), ephemeral-page pattern match, dwell-vs-age ratio.
- `compositeScore(...)` — configurable weights, defaults 0.40/0.35/0.25.
- `reasonFor(tab, subscores)` — single dominant-factor one-liner (§5.4).
- Vitest suite covering: never-accessed-tab fallback, clock-safety (no `NaN`/`Infinity` for very old tabs), duplicate group with a pinned survivor, cold-start neutral irrelevance, blank/new-tab exclusion from duplication scoring.

**Out of scope**: never-suggest filtering (separate pipeline, M3), wiring into live background data (M1/M4 integration), any UI.

**Depends on**: `shared/types.ts` from M0; otherwise independent of M1 and buildable in parallel.

**Done when**
- `npm test` passes, covering every edge case listed above.
- A fixed fixture of ~10 synthetic tabs with known ages/URLs produces hand-verified scores and reasons.

---

### M3 — Never-Suggest Filter Pipeline

**Goal**: One well-tested function separating "eligible for scoring" from "protected," with a machine-readable reason per protected tab.

**Deliverables**
- `filterNeverSuggest(tabs[], settings, activityLog)` returning `{ eligible, protected }`.
- Rules: pinned, active-per-window (§12), audible, internal pages (`chrome://`, extension pages, the dashboard tab itself), incognito-window exclusion, grace period, whitelisted domain, protected group.
- Each protected tab tagged with a reason enum: `pinned | active | audible | internal | incognito | grace-period | whitelisted-domain | protected-group | unsaved-input`.

**Out of scope**: the opt-in unsaved-form-input content script itself (needs the optional permission flow — built in M7); this milestone just accepts a boolean flag and reserves the enum value.

**Depends on**: M1 (activity/pinned/audible data shape), M2 (feeds eligible tabs into scoring).

**Done when**
- Unit tests confirm per-window active-tab exclusion on a multi-window fixture, incognito tabs never appear in `eligible`, whitelisted domains are excluded before scoring runs at all.

---

### M4 — Dashboard UI Shell & Data Flow

**Goal**: The dashboard can request and render live tab+score data — visualization only, no closing yet.

**Deliverables**
- Messaging protocol (`GET_TAB_DATA` request/response, live-update push while dashboard is open).
- `ViewSwitcher` (Suggested / All Tabs / Protected, §9).
- `TabTable`/`TabRow`: checkbox (disabled+locked for protected rows), favicon, title, domain, reason badge, last-active relative time, focus-tab action.
- Shared selection state surviving view switches (§9).
- Header stats (total open, suggested count — no memory-saved stat per §14 Decisions Log).
- Empty state, text-overflow truncation, favicon fallback (§12).

**Out of scope**: actually closing tabs, undo, settings drawer, inline whitelist/protect-group actions (M5–M7).

**Depends on**: M1, M2, M3 (real data), M0 (scaffold).

**Done when**
- With 40+ real tabs open, all three views render correctly, selection persists across view switches, and live tab changes elsewhere patch the list without a jarring re-sort mid-interaction (§12).

---

### M5 — Selection & Cleanup Execution

**Goal**: Turn a reviewed selection into an actual, reliable batch close.

**Deliverables**
- Footer "Close N tabs" wired to a background `CLOSE_BATCH` message.
- Background closes via `chrome.tabs.remove`, confirms each closure via `onRemoved` rather than assuming success, reconciles partial failures (§12 beforeunload edge case).
- Dashboard reflects only tabs that actually closed; anything blocked by a native "Leave site?" prompt stays visible and selected, flagged as not-closed.
- Inline row actions — focus tab, "never suggest this domain," "protect this group" — wired to real settings updates, reflected immediately in the current view.

**Out of scope**: undo (M6); bulk whitelist-management UI (M7) — inline single-row actions only here.

**Depends on**: M4.

**Done when**
- Selecting a mix of suggested + manually-added tabs and clicking Close removes exactly those tabs; a tab with a genuine unsaved form (manually tested) whose close is cancelled by the user stays open and visibly flagged, not silently dropped from tracking.

---

### M6 — Undo System

**Goal**: Every batch close is reversible for the rest of the browser session.

**Deliverables**
- `ClosedBatch` written **before** the close executes (§12), via `chrome.storage.session`, storing the favicon URL only (never a data URI).
- Undo banner ("N tabs closed — Undo") plus a per-session history list, each batch (and each tab within it) independently undoable (§8).
- Restore via `chrome.tabs.create`, falling back to a new window if the original `windowId` is gone.
- Guard against double-restoring the same batch.

**Out of scope**: cross-restart undo — explicitly out of scope per the §8 decision (session-only).

**Depends on**: M5.

**Done when**
- Closing a batch of 5 tabs and clicking Undo reopens all 5 in roughly their prior positions/pinned state; restarting the browser does not resurrect old undo entries.

---

### M7 — Settings, Whitelist/Protection Management & Opt-in Permission Flow

**Goal**: User-facing controls for everything that's been hardcoded/default until now.

**Deliverables**
- Settings drawer: scoring weight sliders, grace-period input, suggestion threshold.
- Whitelist editor: bulk add/remove domains, with the default seed list (§6) pre-populated.
- Group-protection management view: list currently-protected groups, allow unprotecting.
- Opt-in toggle requesting the optional host permission for unsaved-form-input detection via `chrome.permissions.request`; content script gated behind this permission; `chrome.permissions.onRemoved` listener flips the setting off gracefully if revoked externally (§12).

**Out of scope**: none — last functional milestone before hardening.

**Depends on**: M3 (settings feed the filter pipeline), M6.

**Done when**
- Changing a weight slider changes which tabs are suggested on next refresh; adding a domain to the whitelist immediately clears its open tabs from Suggested; granting/revoking the optional permission correctly enables/disables the unsaved-input rule without errors.

---

### M8 — Reliability Hardening & Edge-Case Pass

**Goal**: Deliberately walk the entire §12 list end-to-end, not just whatever each earlier milestone happened to touch in passing.

**Deliverables**: a checklist run-through of every §12 bullet, with fixes for anything still broken (discarded tabs, bulk restore, double-dashboard race, mid-session permission revocation, large-tab-count performance, clock safety, storage pruning actually firing on schedule, etc.).

**Out of scope**: new features.

**Depends on**: M0–M7 complete.

**Done when**: every §12 bullet has been manually or automatically verified; any accepted known limitations (e.g. group protection not surviving a restart) are explicitly documented, not silently missing.

---

### M9 — Polish & Packaging

**Goal**: Ship-ready.

**Deliverables**: final icon set, extension name/description copy, a build/load README, Chrome Web Store listing assets if applicable (screenshots, descriptions), a final manual walkthrough of the full §10 flow end to end.

**Depends on**: M8.

**Done when**: a fresh reviewer can load the unpacked extension from a clean clone using only the README, and successfully complete the full §10 flow (install → review → close → undo) without hitting a rough edge.

---

## 14. Decisions Log

All open questions from the first pass are resolved:

- **Default domain whitelist** ✅ — ships with a small default list, fully user-editable (§6).
- **Tab groups** ✅ — not auto-protected; surfaced as context (group-by in dashboard) plus an opt-in "protect this group" action, symmetric with domain whitelisting (§6).
- **"Potential memory saved" stat** ✅ — dropped from v1; sticking to tab counts only (§10 step 3 header).
- **Incognito windows** ✅ — excluded entirely, no incognito permission requested (§6).

No open questions remain. Next step: begin Milestone 1 (scaffold) unless
further UX/architecture changes come up.
