/**
 * Auto Answer's boundary with the private premium submodule.
 *
 * The implementation (the engine, the LLM judge prompt, usage telemetry, the
 * on-device decision model and its paid download, the savings card's ledger,
 * and transcript sharing) lives in premium/electron/autoAnswer. This file is
 * what the source-available app compiles against: structural types for the
 * parts main.ts, ipcHandlers.ts, preload.ts and MeetingPersistence.ts touch,
 * and a loader that falls back to an inert stand-in when premium/ is absent.
 *
 * Without premium, Auto Answer is unavailable: access is always refused
 * ('auto_answer_unavailable'), the engine ignores transcript, and Settings hides
 * the rows. Nothing here branches on the platform; the premium side owns the
 * macOS / Windows differences (deciderRuntime.ts).
 *
 * premium/electron/autoAnswer/index.ts declares its export as
 * AutoAnswerPremium, so `npm run typecheck:premium` fails when the two drift.
 */


// ─── Access ──────────────────────────────────────────────────────────────────

export interface TrainingConsent {
    version: number;
    grantedAt: string;
}

export type AutoAnswerAccess =
    | { allowed: true; basis: 'pro'; uploads: boolean }
    | { allowed: true; basis: 'sharing'; uploads: true }
    | { allowed: false; basis: 'none'; uploads: false; error: 'auto_answer_access_required' | 'auto_answer_unavailable' };

// ─── Transcript sharing ──────────────────────────────────────────────────────

export interface TrainingOfferedMeeting {
    meetingId: string;
    startTime: number;
    durationMs: number;
    mode: string | null;
    transcript: Array<{ speaker: string; text: string; timestamp: number; final?: boolean }>;
    knownNames?: string[];
}

export interface TrainingUploaderDeps {
    dir: string;
    apiBase: () => string;
    installId: () => string | undefined;
    callerHeaders: () => Promise<Record<string, string>>;
    appVersion: string;
    platform: string;
    access: () => { allowed: boolean; basis: 'pro' | 'sharing' | 'none'; uploads: boolean };
    consent: () => TrainingConsent | null | undefined;
    /** premium's UploaderDeps takes it (default: the global fetch); the app passes one that reads x-natively-notices */
    fetchImpl?: typeof fetch;
}

export interface TrainingUploader {
    meetingStarted(): void;
    noteAutoAnswerRan(): void;
    offerMeeting(m: TrainingOfferedMeeting): void;
    start(): void;
    stop(): void;
    flush(): Promise<void>;
    withdraw(): void;
}

// ─── The module ──────────────────────────────────────────────────────────────

export interface AutoAnswerPremium {
    /** False only in the stand-in below. */
    readonly available: boolean;
    autoAnswerAccess(input: { proOrTrial: boolean; consent: unknown }): AutoAnswerAccess;
    newTrainingConsent(now?: Date): TrainingConsent;
    createTrainingUploader(deps: TrainingUploaderDeps): TrainingUploader;
    setTrainingMeetingSink(fn: ((m: TrainingOfferedMeeting) => void) | null): void;
    offerTrainingMeeting(m: TrainingOfferedMeeting): void;
}

// ─── Stand-in for builds without premium/ ────────────────────────────────────

const noop = (): void => { /* Auto Answer is not part of this build */ };

export const UNAVAILABLE_AUTO_ANSWER: AutoAnswerPremium = Object.freeze({
    available: false,
    autoAnswerAccess: (): AutoAnswerAccess => ({ allowed: false, basis: 'none', uploads: false, error: 'auto_answer_unavailable' }),
    newTrainingConsent: (now: Date = new Date()): TrainingConsent => ({ version: 1, grantedAt: now.toISOString() }),
    createTrainingUploader: (): TrainingUploader => ({
        meetingStarted: noop, noteAutoAnswerRan: noop, offerMeeting: noop, start: noop, stop: noop,
        flush: async () => { /* nothing to send */ }, withdraw: noop,
    }),
    setTrainingMeetingSink: noop,
    offerTrainingMeeting: noop,
});

let loaded: AutoAnswerPremium | null = null;

/**
 * The premium Auto Answer module, or the stand-in. Loaded once. `load` is for
 * tests; production uses the bundled require (esbuild inlines premium/ when it
 * is checked out; the core-smoke build marks it external and it fails here).
 */
export function loadAutoAnswerPremium(load?: () => unknown): AutoAnswerPremium {
    if (loaded && !load) return loaded;
    let mod: AutoAnswerPremium = UNAVAILABLE_AUTO_ANSWER;
    try {
        const m = (load ? load() : null) as { autoAnswerPremium?: AutoAnswerPremium } | null;
        if (m?.autoAnswerPremium?.available) mod = m.autoAnswerPremium;
    } catch {
        console.log('[AutoAnswer] premium module not available: Auto Answer is off in this build.');
    }
    if (!load) loaded = mod;
    return mod;
}
