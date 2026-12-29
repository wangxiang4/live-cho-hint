// src/lib/cards/cardPolicy.mjs
//
// Every rule for when an onboarding or feedback card may show, as pure
// functions over a plain ledger object (toaster policy,
// docs/superpowers/specs/2026-09-26-toaster-policy-design.md §2–§4, §8).
//
// The ledger lives in the main process (electron/services/cards/CardLedger.ts)
// and the launcher's scheduler reads it; both apply these functions, so the
// rules cannot drift between them. No platform branches, no I/O.

export const DAY_MS = 24 * 60 * 60 * 1000;

export const CARDS = Object.freeze({
  browser_extension: Object.freeze({ cls: 'onboarding', followUpAfterActedMs: 7 * DAY_MS }),
  demo_video: Object.freeze({ cls: 'onboarding' }),
  review_prompt: Object.freeze({ cls: 'review' }),
  found_us: Object.freeze({ cls: 'survey', gapMs: 2 * DAY_MS, maxShows: 2 }),
});

export const OUTCOMES = Object.freeze(['shown', 'acted', 'later', 'never', 'interrupted']);

/**
 * Wait after the 1st and 2nd "not now". A card shows at most three times, so
 * the 3rd "not now" retires it (the user's chosen rule: "each card shows at
 * most 3 times ever").
 */
export const STRIKE_GAPS_MS = Object.freeze([7 * DAY_MS, 21 * DAY_MS]);
export const MAX_STRIKES = 3;

/**
 * Onboarding cards come at least 24 hours apart, across launches (2026-11-09):
 * a restart must not bring the next one straight after the last.
 */
export const ONBOARDING_GAP_MS = DAY_MS;

const DEFAULT_ENTRY = Object.freeze({
  shows: 0,
  strikes: 0,
  nextEligibleAt: null,
  retired: false,
  retiredReason: null,
  retiredUntil: null,
  lastShownAt: null,
  followUpPending: false,
});

/** @returns {import('./cardPolicy.d.mts').Ledger} */
export function emptyLedger(now) {
  return { version: 1, firstLaunchAt: now, launchCount: 0, imported: {}, cards: {} };
}

/** A card's record, with defaults for a card never seen. */
export function entryOf(ledger, id) {
  return { ...DEFAULT_ENTRY, ...(ledger?.cards?.[id] ?? {}) };
}

function assertCard(id) {
  if (!Object.prototype.hasOwnProperty.call(CARDS, id)) throw new Error(`unknown card: ${id}`);
}

function withEntry(ledger, id, entry) {
  return { ...ledger, cards: { ...ledger.cards, [id]: entry } };
}

export function applyOutcome(ledger, id, outcome, now) {
  assertCard(id);
  if (!OUTCOMES.includes(outcome)) throw new Error(`unknown outcome: ${outcome}`);
  const card = CARDS[id];
  const e = entryOf(ledger, id);

  switch (outcome) {
    case 'interrupted':
      return ledger;

    case 'shown': {
      if (card.cls === 'survey') {
        const shows = e.shows + 1;
        const entry = { ...e, shows, lastShownAt: now, nextEligibleAt: now + card.gapMs };
        return withEntry(ledger, id, shows >= card.maxShows ? { ...entry, retired: true, retiredReason: 'shows' } : entry);
      }
      return withEntry(ledger, id, { ...e, shows: e.shows + 1, lastShownAt: now });
    }

    case 'never':
      return withEntry(ledger, id, { ...e, retired: true, retiredReason: 'never' });

    case 'acted': {
      if (card.followUpAfterActedMs && !e.followUpPending) {
        return withEntry(ledger, id, { ...e, followUpPending: true, nextEligibleAt: now + card.followUpAfterActedMs });
      }
      return withEntry(ledger, id, { ...e, retired: true, retiredReason: 'acted', followUpPending: false });
    }

    case 'later': {
      if (e.followUpPending) {
        return withEntry(ledger, id, { ...e, retired: true, retiredReason: 'acted', followUpPending: false });
      }
      const strikes = e.strikes + 1;
      if (card.cls === 'survey') {
        const wait = now + card.gapMs;
        return withEntry(ledger, id, { ...e, strikes, nextEligibleAt: isNum(e.nextEligibleAt) ? Math.max(e.nextEligibleAt, wait) : wait });
      }
      if (strikes >= MAX_STRIKES) {
        return withEntry(ledger, id, { ...e, strikes, retired: true, retiredReason: 'strikes' });
      }
      return withEntry(ledger, id, { ...e, strikes, nextEligibleAt: now + STRIKE_GAPS_MS[strikes - 1] });
    }

    default:
      return ledger;
  }
}

/** When an onboarding-class card last showed (ms), or null when none has. */
export function lastOnboardingShownAt(ledger) {
  let last = null;
  for (const [id, card] of Object.entries(CARDS)) {
    if (card.cls !== 'onboarding') continue;
    const t = ledger?.cards?.[id]?.lastShownAt;
    if (isNum(t) && (last === null || t > last)) last = t;
  }
  return last;
}

export function msUntilCardAllowed(ledger, id, now) {
  if (!Object.prototype.hasOwnProperty.call(CARDS, id)) return null;
  const e = entryOf(ledger, id);
  if (e.retired) return null;
  let at = now;
  if (isNum(e.nextEligibleAt)) at = Math.max(at, e.nextEligibleAt);
  if (isNum(e.retiredUntil)) at = Math.max(at, e.retiredUntil);
  if (CARDS[id].cls === 'review') {
    at = Math.max(at, ledger.firstLaunchAt + DAY_MS);
  } else if (CARDS[id].cls === 'onboarding') {
    const lastOnboarding = lastOnboardingShownAt(ledger);
    if (lastOnboarding !== null) at = Math.max(at, lastOnboarding + ONBOARDING_GAP_MS);
  }
  return at - now;
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * Seed the ledger from what users already did before it existed, so nobody is
 * asked again. Never overwrites a card the ledger already knows (any show or
 * strike, or retired); ignores fields of the wrong type.
 *
 */
export function migrateLegacy(ledger, legacy, now) {
  if (!legacy || typeof legacy !== 'object') return ledger;
  let l = ledger;
  const untouched = (id) => {
    const e = entryOf(l, id);
    return !e.retired && e.shows === 0 && e.strikes === 0;
  };
  const retire = (id) => {
    if (untouched(id)) l = withEntry(l, id, { ...entryOf(l, id), retired: true, retiredReason: 'migrated' });
  };
  const strike = (id, count, lastShownAt) => {
    if (!isNum(count) || count < 1 || !isNum(lastShownAt) || !untouched(id)) return;
    const strikes = Math.min(count, MAX_STRIKES - 1);
    l = withEntry(l, id, { ...entryOf(l, id), strikes, lastShownAt, nextEligibleAt: lastShownAt + STRIKE_GAPS_MS[strikes - 1] });
  };

  if (legacy.reviewed === true || legacy.reviewNever === true) retire('review_prompt');
  if (legacy.stageShows && typeof legacy.stageShows === 'object') {
    for (const [id, v] of Object.entries(legacy.stageShows)) {
      if (Object.prototype.hasOwnProperty.call(CARDS, id) && v && typeof v === 'object') strike(id, v.count, v.lastShownAt);
    }
  }

  if (isNum(legacy.firstSeenAt) && legacy.firstSeenAt < l.firstLaunchAt) l = { ...l, firstLaunchAt: legacy.firstSeenAt };
  if (isNum(legacy.startupCount) && legacy.startupCount > l.launchCount) l = { ...l, launchCount: legacy.startupCount };
  return l;
}
