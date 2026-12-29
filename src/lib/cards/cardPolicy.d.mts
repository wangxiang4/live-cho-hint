export type CardId = 'browser_extension' | 'demo_video' | 'review_prompt' | 'found_us';
export type CardClass = 'onboarding' | 'review' | 'survey';
export type Outcome = 'shown' | 'acted' | 'later' | 'never' | 'interrupted';

export interface CardConfig {
  cls: CardClass;
  followUpAfterActedMs?: number;
  /** Survey cards: the wait after each showing (ms). */
  gapMs?: number;
  /** Survey cards: the showing that retires it. */
  maxShows?: number;
}

export interface Entry {
  shows: number;
  strikes: number;
  nextEligibleAt: number | null;
  retired: boolean;
  retiredReason: 'acted' | 'never' | 'strikes' | 'shows' | 'migrated' | null;
  retiredUntil: number | null;
  lastShownAt: number | null;
  followUpPending: boolean;
}

export interface Ledger {
  version: 1;
  firstLaunchAt: number;
  launchCount: number;
  imported: Partial<Record<'main' | 'renderer', number>>;
  cards: Partial<Record<CardId, Partial<Entry>>>;
}

export interface LegacyCardHistory {
  firstSeenAt?: number;
  startupCount?: number;
  reviewed?: boolean;
  reviewNever?: boolean;
  stageShows?: Partial<Record<CardId, { count: number; lastShownAt: number }>>;
}

export const DAY_MS: number;
export const CARDS: Readonly<Record<CardId, CardConfig>>;
export const OUTCOMES: readonly Outcome[];
export const STRIKE_GAPS_MS: readonly number[];
export const MAX_STRIKES: number;
export const ONBOARDING_GAP_MS: number;

export function emptyLedger(now: number): Ledger;
export function entryOf(ledger: Ledger, id: CardId | string): Entry;
export function applyOutcome(ledger: Ledger, id: CardId | string, outcome: Outcome | string, now: number, meta?: { until?: number }): Ledger;
export function lastOnboardingShownAt(ledger: Ledger): number | null;
export function msUntilCardAllowed(ledger: Ledger, id: CardId | string, now: number): number | null;
export function migrateLegacy(ledger: Ledger, legacy: LegacyCardHistory | null | undefined, now: number): Ledger;
