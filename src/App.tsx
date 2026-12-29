import React, { useState, useEffect, useCallback, useRef, useSyncExternalStore } from "react" // forcing refresh
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { ToastProvider, ToastViewport } from "./components/ui/toast"
import HindsightStatusBanner from "./components/HindsightStatusBanner"
import SettingsPopup from "./components/SettingsPopup" // Keeping for legacy/specific window support if needed
import Launcher, { type LauncherRequest } from "./components/Launcher"
import ModelSelectorWindow from "./components/ModelSelectorWindow"
import { OverlayPillWindow, OverlayToggleWindow } from "./components/OverlayAuxWindows"
import SettingsOverlay from "./components/SettingsOverlay"
import StartupSequence from "./components/StartupSequence"
import { EXIT_MS, launcherLanding } from "./components/startup/splashTimeline"
import { AnimatePresence, motion, useReducedMotion } from "framer-motion"
import UpdateBanner from "./components/UpdateBanner"
import MeetingOfferToast from "./components/MeetingOfferToast"
import { OrchestratorProvider, OrchestratedToasterHost, setUserState as setOrchestratorUserState, emitOrchestratorEvent } from "./components/onboarding/OrchestratedToasterHost"
import { useGuide } from './components/guide/useGuide';
import { LauncherGuide } from "./components/guide/LauncherGuide"
// NOTE: explicit `.ts` extension is load-bearing. Vite's default resolver
// tries `.mjs` before `.ts` (see DEFAULT_EXTENSIONS in vite/dist/node/constants.js),
// and this directory also has an `orchestrator.mjs` companion (kept for
// `node --test`, which can't run TypeScript directly). An unqualified
// specifier here silently resolved to the `.mjs` file's no-op stub
// orchestrator instead of the real class — the entire onboarding flow
// (permissions/browser-ext/trial-promo toasters) was silently inert, AND
// the stub's getSnapshot() returned a fresh object every call, which
// tripped useSyncExternalStore's referential-equality check into an
// infinite re-render loop (React's "Maximum update depth exceeded"),
// unmounting the whole tree — the black-screen root cause. Do not remove
// the extension.
import { getOrchestrator } from "./lib/onboarding/orchestrator.ts"
import { savedMeetingAudio } from "./lib/startMeetingRequest"
import { ProviderChangeNotice, type EmbeddingDegradedNotice } from "./components/ProviderChangeNotice"
import { clampOverlayOpacity, OVERLAY_OPACITY_DEFAULT, getDefaultOverlayOpacity } from "./lib/overlayAppearance"
import { getMeetingInterfaceTheme, resolveMeetingInterfaceTheme, type MeetingInterfaceTheme } from './lib/meetingInterfaceTheme'
import { requiredPermissionsGranted, startupPermissionsAttention } from './lib/permissionsCardPolicy.mjs'
import { forcedCardFromQuery } from './lib/onboarding/devOverrides.ts'
import { isMac } from "./utils/platformUtils"
import { trackAppOpen } from "./lib/toasterGating"
import { analytics } from "./lib/analytics/analytics.service"
import { ErrorBoundary } from "./components/ErrorBoundary"
import { GENIE_CLOSE_MS } from "./components/onboarding/useGenieCard"
import { useResolvedTheme } from "./hooks/useResolvedTheme"
import { useDiagramRenderHost } from "./lib/diagram/diagramRuntime"
import { WelcomeFlow } from "./components/onboarding/WelcomeFlow"
import { shouldShowWelcome, hasOnboardingHistory, WELCOME_SEEN_KEY, LEGACY_PERMS_SHOWN_KEY, ONBOARDING_STATE_KEY } from "./lib/onboarding/welcomeGate.mjs"

// How often the launcher may re-read the card inputs when it regains focus
// (main caches /usage for 60 s; toaster policy §6 row 18).
const CARD_INPUTS_FOCUS_REFRESH_MS = 5 * 60_000;


const queryClient = new QueryClient()
const CropperWindow = React.lazy(() => import('./components/Cropper'))

// The meeting overlay's component is by far the largest in the app and only
// the overlay window renders it, but a static import put it in the one bundle
// that all seven windows load (launcher, overlay, pill, toggle, settings
// popup, model selector, cropper). Loaded on demand, the other six never
// parse it. The overlay window starts the request while this module is still
// evaluating, so its content is not held back to the first render.
//
// Only this component is split. The pill and toggle stay static on purpose:
// the main process replays the overlay's state to them when they finish
// loading (WindowHelper's did-finish-load handler), and a component that
// mounts a moment later would miss that replay. The settings popup and model
// selector are left static as well; they are sized on first open and that has
// not been checked against a later mount.
const loadNativelyInterface = () => import('./components/NativelyInterface')
const NativelyInterface = React.lazy(loadNativelyInterface)
if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('window') === 'overlay') {
  void loadNativelyInterface().catch(() => { /* surfaced by the lazy boundary on render */ })
}

type LauncherIsolation = 'onboarding' | 'global-surfaces' | 'permissions-toaster' | 'no-modals' | null


// The manager card's drop shadow (.manager-panel-shell in index.css), carried
// by GenieModal's stand-in while the card is mid-genie.

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  )).filter((element) => !element.hasAttribute('inert') && element.offsetParent !== null)
}

// The Electron main process only appends `isolate` during an explicit dev-mode
// native-OOM run. Keeping this query-driven and default-off makes it impossible
// for packaged launcher sessions to lose product surfaces accidentally.
function getLauncherIsolation(): LauncherIsolation {
  try {
    if (!(import.meta as any)?.env?.DEV) return null
    const isolate = new URLSearchParams(window.location.search).get('isolate')
    return isolate === 'onboarding' || isolate === 'global-surfaces' || isolate === 'permissions-toaster' || isolate === 'no-modals' ? isolate : null
  } catch {
    return null
  }
}

const App: React.FC = () => {
  const isLight = useResolvedTheme() === 'light';
  // The launcher and the overlay both mount App, and both can be asked by the
  // main process to draw a diagram for the Phone Mirror (it has no DOM).
  // Mermaid itself loads only when such a request actually arrives.
  useDiagramRenderHost();
  const isSettingsWindow = new URLSearchParams(window.location.search).get('window') === 'settings';
  const isLauncherWindow = new URLSearchParams(window.location.search).get('window') === 'launcher';
  const isOverlayWindow = new URLSearchParams(window.location.search).get('window') === 'overlay';
  const isModelSelectorWindow = new URLSearchParams(window.location.search).get('window') === 'model-selector';
  const isCropperWindow = new URLSearchParams(window.location.search).get('window') === 'cropper';
  // Overlay aux windows: the TopPill and the resize toggle live in their own
  // tiny BrowserWindows so the main overlay window can hug the shell card
  // exactly (no transparent-but-interactive regions).
  const isOverlayPillWindow = new URLSearchParams(window.location.search).get('window') === 'overlay-pill';
  const isOverlayToggleWindow = new URLSearchParams(window.location.search).get('window') === 'overlay-toggle';
  const launcherIsolation = getLauncherIsolation();
  const isolateOnboarding = launcherIsolation === 'onboarding' || launcherIsolation === 'global-surfaces';
  const isolatePermissionsToaster = launcherIsolation === 'permissions-toaster';
  const isolateGlobalSurfaces = launcherIsolation === 'global-surfaces';

  // Default to launcher if not specified (dev mode safety). The overlay aux
  // windows (pill/toggle) MUST be excluded: they early-return minimal JSX, but
  // hooks above those returns still run — without the exclusion each aux
  // renderer would fire launcher-only effects (analytics app-open/close, the
  // onboarding orchestrator, permission pushes) two extra times per launch.
  const isDefault =
    !isSettingsWindow &&
    !isOverlayWindow &&
    !isModelSelectorWindow &&
    !isCropperWindow &&
    !isOverlayPillWindow &&
    !isOverlayToggleWindow;

  // Initialize Analytics
  useEffect(() => {
    // Only init if we are in a main window context to avoid duplicate events from helper windows
    // Actually, we probably want to track app open from the main entry point.
    // Let's protect initialization to ensure single run per window.
    // The service handles single-init, but let's be thoughtful about WHICH window tracks "App Open".
    // Launcher is the main entry. Overlay is the "Assistant".
    //
    // Undetectable mode first (audit 2026-12-02): every window reads it before
    // gtag.js is loaded, and follows later switches, so no window talks to
    // Google while the app is undetectable. Only the launcher used to set it,
    // after analytics had already started everywhere.
    let cancelled = false;
    void analytics.startAnalytics(window.electronAPI?.getUndetectable).then((running) => {
      if (cancelled || !running) return;
      if (isLauncherWindow || isDefault) {
        analytics.trackAppOpen();
      }
      if (isOverlayWindow) {
        analytics.trackAssistantStart();
      }
    });
    const removeUndetectableListener = window.electronAPI?.onUndetectableChanged?.((undetectable) => {
      analytics.setUndetectable(undetectable);
      if (!undetectable) analytics.initAnalytics();
    });

    // Cleanup / Session End
    const handleUnload = () => {
      if (isOverlayWindow) {
        analytics.trackAssistantStop();
      }
      if (isLauncherWindow || isDefault) {
        analytics.trackAppClose();
      }
    };

    window.addEventListener('beforeunload', handleUnload);
    return () => {
      cancelled = true;
      removeUndetectableListener?.();
      window.removeEventListener('beforeunload', handleUnload);
    };
  }, [isLauncherWindow, isOverlayWindow, isDefault]);

  // State
  const [showStartup, setShowStartup] = useState(true);
  // Stable identity: StartupSequence arms its dismissal timers in a
  // useEffect(deps:[onComplete]). An inline closure would be a new identity on
  // every App re-render — and the boot path re-renders many times (7-10 async
  // IPCs each setState on resolve, plus orchestrator notifies). That would tear
  // down and re-arm BOTH the primary AND the 5s hard-cap timer on every
  // render, so under a slow/re-render-heavy boot the hard-cap could keep
  // resetting and never fire — the "stuck at the startup animation" symptom.
  // Memoizing to [] makes the splash timers arm exactly once.
  const dismissStartup = useCallback(() => setShowStartup(false), []);

  // First-launch welcome, shown after the splash and before the launcher on a
  // fresh install only (src/lib/onboarding/welcomeGate.mjs). null = not decided
  // yet: the splash holds until it is, because showing the launcher first let
  // it mount and start the orchestrator's clock, so the permissions card opened
  // on top of the welcome when the flag read landed after the splash (a
  // busy first boot). WELCOME_DECIDE_TIMEOUT_MS below bounds the wait.
  const [showWelcome, setShowWelcome] = useState<boolean | null>(null);
  const readWelcomeLocal = useCallback(() => {
    try {
      return {
        welcomeSeen: localStorage.getItem(WELCOME_SEEN_KEY) === '1',
        permsShown: localStorage.getItem(LEGACY_PERMS_SHOWN_KEY) === '1',
        onboarded: hasOnboardingHistory(localStorage.getItem(ONBOARDING_STATE_KEY)),
      };
    } catch {
      // No storage: treat as seen rather than risk showing it every launch.
      return { welcomeSeen: true, permsShown: false, onboarded: false };
    }
  }, []);
  // Welcome, then the shortcut tour (WelcomeFlow owns the step). Marked seen
  // only when the tour ends (finished or skipped), so quitting halfway brings
  // the welcome back.
  const finishWelcome = useCallback(() => {
    try { localStorage.setItem(WELCOME_SEEN_KEY, '1'); } catch {}
    window.electronAPI?.onboardingSetFlag?.('seenStartup', true).catch(() => {});
    setShowWelcome(false);
  }, []);
  // A hung flag read must never trap the user on the splash: decide from the
  // local mirrors alone. Functional update, so a real answer that already
  // landed is kept.
  useEffect(() => {
    const WELCOME_DECIDE_TIMEOUT_MS = 4000;
    const t = setTimeout(() => {
      setShowWelcome(prev => prev ?? shouldShowWelcome(null, readWelcomeLocal()));
    }, WELCOME_DECIDE_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [readWelcomeLocal]);

  /**
   * Tell main the boot reveal has landed, so it can restore background
   * throttling on this window.
   *
   * WindowHelper creates the launcher with `backgroundThrottling: false`
   * because Chromium stops rAF for a hidden window and this reveal is a Framer
   * Motion transition — but nothing turned it back on, so the opt-out outlived
   * the one-shot animation. Measured 2026-09-03: a hidden window with the
   * opt-out ran 600 rAF frames in 10s where a throttled one ran 0, which means
   * a launcher hidden during summary generation kept compositing ~19 infinite
   * `.mn-skel` animations off screen.
   *
   * Hung off the entrance animation's own completion rather than a timer, so
   * the reveal is provably finished before throttling returns. Once only —
   * AnimatePresence can re-run this branch.
   */
  const revealReported = useRef(false);
  const reportRevealComplete = useCallback(() => {
    if (revealReported.current) return;
    if (!(isLauncherWindow || isDefault)) return;
    revealReported.current = true;
    try {
      window.electronAPI?.notifyLauncherRevealComplete?.();
    } catch {
      /* a missing bridge just means throttling stays as it was */
    }
  }, [isLauncherWindow, isDefault]);

  // Bug 1 + Bug 2: only mount the launcher-side floating card AFTER the
  // startup animation has finished AND a 3s settle window has elapsed.
  // Triggers `false → true` 3s after `showStartup` flips false; tracked via
  // a single boolean so the IPC subscription + motion entrance don't fire
  // during the startup animation or while the main UI is still settling.
  const [showHindsightBanner, setShowHindsightBanner] = useState(false);
  useEffect(() => {
    if (showStartup || showWelcome !== false) return; // never schedule while startup or the welcome is up
    const t = setTimeout(() => setShowHindsightBanner(true), 3000);
    return () => clearTimeout(t);
  }, [showStartup, showWelcome]);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  /* Settings deep-link target, plus a sequence number that increments on EVERY
     request even when the tab is unchanged.

     Without `seq`, re-issuing the SAME tab was a silent no-op: setState with an
     equal value does not re-render, so SettingsOverlay's sync effect never ran.
     That was invisible while a tab id mapped to exactly one view, and became a
     real defect once Retrieval grew Embedding/Reranker sub-tabs — clicking AI
     Providers' lightweight-embedding notice a second time (after browsing to
     the Reranker sub-tab) left the user where they were. Reproduced live
     2026-09-15 before this fix. */
  const [settingsNav, setSettingsNav] = useState<{ tab: string; seq: number }>({ tab: 'general', seq: 0 });
  const reduceManagerMotion = useReducedMotion() ?? false;

  // The launcher's entrance after the splash: it is laid out under the black
  // at once, held slightly off its size, and lands as the black lifts (the
  // exit in splashTimeline.ts). Run as a Web Animation on `transform` so it
  // stays on the compositor while the launcher is still mounting, and nothing
  // is left on the element afterwards. After the welcome, or with reduced
  // motion, the launcher keeps its plain fade-up instead.
  const cameFromWelcome = useRef(false);
  if (showWelcome) cameFromWelcome.current = true;
  // The first-run Welcome happened this launch: the permissions card may be
  // followed by one more card (src/lib/onboarding/launchSession.mjs).
  useEffect(() => {
    if (showWelcome && (isLauncherWindow || isDefault)) setOrchestratorUserState({ welcomeThisLaunch: true });
  }, [showWelcome, isLauncherWindow, isDefault]);
  const launcherLands = !cameFromWelcome.current && !reduceManagerMotion;
  const launcherLanded = useRef(false);
  const landLauncher = useCallback((el: HTMLDivElement | null) => {
    if (!el || launcherLanded.current) return;
    launcherLanded.current = true;
    if (typeof el.animate !== 'function') {
      reportRevealComplete();
      return;
    }
    const { keyframes, delay, duration } = launcherLanding();
    // The landing ends after the splash has been removed, so its end is what
    // tells main the reveal is over (see reportRevealComplete).
    el.animate(keyframes, { delay, duration, fill: 'backwards' }).finished.then(reportRevealComplete, reportRevealComplete);
  }, [reportRevealComplete]);

  const openSettingsExclusive = useCallback((tab: string = 'general') => {
    setSettingsNav(prev => ({ tab, seq: prev.seq + 1 }));
    setIsSettingsOpen(true);
  }, []);

  // Settings › About's Search and Demo meeting: close Settings and ask the
  // Launcher to open its search bar / that meeting.
  const [launcherRequest, setLauncherRequest] = useState<LauncherRequest | null>(null);
  const openLauncherSearch = useCallback(() => {
    setIsSettingsOpen(false);
    setLauncherRequest({ kind: 'search', seq: Date.now() });
  }, []);
  const openLauncherMeeting = useCallback((id: string) => {
    setIsSettingsOpen(false);
    setLauncherRequest({ kind: 'meeting', id, seq: Date.now() });
  }, []);
  // The first-run guide's step 8: Settings closed, the Launcher back on Home.
  const openLauncherHome = useCallback(() => {
    setIsSettingsOpen(false);
    setLauncherRequest({ kind: 'home', seq: Date.now() });
  }, []);
  // The notes window's "Open meeting" after Stop (main sends it to the launcher only).
  useEffect(() => {
    const off = window.electronAPI?.onLauncherOpenMeeting?.((id) => { if (id) openLauncherMeeting(id); });
    return () => { off?.(); };
  }, [openLauncherMeeting]);
  // The calendar reminder's "Running late" (main sends it to the launcher
  // only): received here, where it is always mounted, so it lands even with a
  // meeting's page or Settings open. The Launcher goes back to its list and
  // opens the draft (assist/AssistToday.tsx).
  useEffect(() => {
    const off = window.electronAPI?.onAssistReminderDraft?.((req) => {
      if (!req?.event?.id) return;
      setIsSettingsOpen(false);
      setLauncherRequest({ kind: 'reminder-draft', event: req.event, draftKind: req.kind ?? 'running_late', seq: Date.now() });
    });
    return () => { off?.(); };
  }, []);

  // Overlay opacity — only meaningful when isOverlayWindow, but stored centrally
  // so it can be initialized once from localStorage and updated via IPC.
  const [overlayOpacity, setOverlayOpacity] = useState<number>(() => {
    const stored = localStorage.getItem('natively_overlay_opacity');
    const parsed = stored ? parseFloat(stored) : NaN;
    // Treat missing value or the old default (0.65) as "not user-set"
    const isUserSet = Number.isFinite(parsed) && parsed !== OVERLAY_OPACITY_DEFAULT;
    return isUserSet ? clampOverlayOpacity(parsed) : getDefaultOverlayOpacity();
  });

  const [meetingInterfaceTheme, setMeetingInterfaceThemeState] = useState<MeetingInterfaceTheme>(getMeetingInterfaceTheme);


  
  // Ollama Auto-Pull State
  const [ollamaPullStatus, setOllamaPullStatus] = useState<'idle' | 'downloading' | 'complete' | 'failed'>('idle');
  const [ollamaPullPercent, setOllamaPullPercent] = useState<number>(0);
  const [ollamaPullMessage, setOllamaPullMessage] = useState<string>('');

  // Re-index State
  const [incompatibleWarning, setIncompatibleWarning] = useState<{count: number; oldProvider: string; newProvider: string} | null>(null);
  // Automatic background re-index progress (fired after an embedding-model upgrade).
  const [reindexProgress, setReindexProgress] = useState<{done: number; total: number} | null>(null);
  // Re-index was asked for and its first progress event has not arrived yet:
  // the card shows 0 of the warning's count meanwhile instead of closing.
  const [reindexPending, setReindexPending] = useState<number | null>(null);
  const reindexShown = reindexProgress ?? (reindexPending != null ? { done: 0, total: reindexPending } : null);
  // Semantic search fell back to another embedding provider, or its space
  // could not be saved. Shown for a few seconds in the corner notice.
  const [embeddingNotice, setEmbeddingNotice] = useState<EmbeddingDegradedNotice | null>(null);


  // ── Onboarding toasters now handled by OnboardingOrchestrator ──
  // (No local state for permissions / trial promo toasters.)

  const orch = (isLauncherWindow || isDefault) ? getOrchestrator() : null;
  // Stable subscribe/snapshot refs for useSyncExternalStore — without these,
  // .bind() creates a new function on every render, causing the store to
  // tear down and re-subscribe unnecessarily.
  const orchSubscribe = React.useCallback(
    (cb: () => void) => orch ? orch.subscribe(cb) : () => {},
    [orch],
  );
  const orchSnapshot = React.useCallback(
    () => orch ? orch.getSnapshot() : null,
    [orch],
  );
  const orchState = useSyncExternalStore(orchSubscribe, orchSnapshot);
  // The update card is a full-window card too (2026-11-09): it opens only when
  // nothing else holds the screen, and while open it holds the card
  // scheduler's one slot, so no onboarding card opens over it.
  const updateCardMayOpen = !showStartup && showWelcome === false && !isSettingsOpen
    && !orchState?.activeToasterId;
  const claimUpdateSlot = useCallback((force?: boolean) => (orch ? orch.claimExternalCard('update', { force }) : true), [orch]);
  const releaseUpdateSlot = useCallback(() => { orch?.releaseExternalCard('update'); }, [orch]);
  // First-run guide (components/guide/LauncherGuide.tsx). While it runs it holds
  // the card slot, so no other card opens over it, and the trial-ended card
  // waits: the guide jumps to its plans step, which says the same thing in
  // place. The card is only deferred, so it still opens if the guide ends
  // with the trial still over.
  const guide = useGuide();
  const guideHoldsScreen = (isLauncherWindow || isDefault) && guide.state?.status === 'active';
  useEffect(() => {
    if (!orch || !guideHoldsScreen) return;
    // The slot may be taken (an update card, or the trial-ended flag not yet
    // cleared): keep asking each time the orchestrator changes until it is ours.
    let held = orch.claimExternalCard('first_run_guide', { force: true });
    const off = held ? undefined : orch.subscribe(() => {
      if (!held) held = orch.claimExternalCard('first_run_guide', { force: true });
    });
    return () => { off?.(); orch.releaseExternalCard('first_run_guide'); };
  }, [orch, guideHoldsScreen]);
  // Start the onboarding orchestrator (launcher window only). Stages are
  // registered lazily; the drain loop only runs while foreground + homepage
  // mounted.
  useEffect(() => {
    if (!isLauncherWindow && !isDefault) return;
    // A/B KILL-SWITCH (2026-07-10): ?noorch=1 (set by WindowHelper when
    // NATIVELY_DISABLE_ONBOARDING_ORCH=1) skips the onboarding orchestrator
    // entirely — no drain loop, no toasters. Lets the same build A/B the
    // orchestrator ON vs OFF to confirm/deny the 2026-07-04 native-leak
    // regression in the field. Remove once the leak fix is field-verified.
    if ((import.meta.env.DEV && new URLSearchParams(window.location.search).get('noorch') === '1') || isolateOnboarding) {
      console.warn(`[LeakTest] onboarding orchestrator disabled (${isolateOnboarding ? 'launcher isolation' : '?noorch=1'})`);
      return;
    }
    let cancelled = false;
    let stopFn: (() => void) | null = null;
    // Explicit `.ts` extensions here for the same reason as the static
    // import above — Vite resolves the sibling `.mjs` test companions first.
    // We use `getOrchestrator()` (statically imported at line 30) directly —
    // the previous dynamic `import('./lib/onboarding/orchestrator.ts')` was
    // dead code: orchestrator.ts is already in the static graph (App.tsx:30
    // and OrchestratedToasterHost.tsx:16), and the dynamic fetch just earned
    // a Vite "mixed static+dynamic import" warning without saving bytes.
    // stageCatalog stays dynamic — it is a `.mjs`-only module with no other
    // importer, so the dynamic boundary is the only thing keeping it out of
    // the launcher's initial bundle.
    import('./lib/onboarding/stageCatalog.ts').then(({ STAGES }) => {
      if (cancelled) return;
      const orch = getOrchestrator();
      orch.start(STAGES);
      stopFn = () => orch.stop();
      // DEV-only card overrides (?forceCard, ?review=force,
      // ?extToaster=force): the card goes through the orchestrator, takes the
      // one slot like any card, and records no ledger outcome (spec §10).
      const forced = import.meta.env.DEV ? forcedCardFromQuery(window.location.search) : null;
      if (forced) orch.forceCard(forced);
    });
    return () => {
      cancelled = true;
      stopFn?.();
    };
  }, [isLauncherWindow, isDefault, isolateOnboarding]);

  // Pause the orchestrator while a foreground settings surface is open so
  // toasters never appear over the user's settings interaction. On the way
  // out, resume only once the card has poured back into the slot: a toaster
  // pouring out of it at the same moment reads as a tangle.
  const surfaceWasOpenRef = useRef(false);
  useEffect(() => {
    if (!isLauncherWindow && !isDefault) return;
    if (isSettingsOpen) {
      surfaceWasOpenRef.current = true;
      emitOrchestratorEvent({ type: 'launcher:unmounted' });
      return;
    }
    if (!surfaceWasOpenRef.current) {
      emitOrchestratorEvent({ type: 'launcher:mounted' });
      return;
    }
    surfaceWasOpenRef.current = false;
    const t = setTimeout(() => emitOrchestratorEvent({ type: 'launcher:mounted' }), GENIE_CLOSE_MS);
    return () => clearTimeout(t);
  }, [isSettingsOpen, isLauncherWindow, isDefault]);

  useEffect(() => {
    // Track app opens for global gating
    trackAppOpen();

    // Clean up old local storage
    localStorage.removeItem('useLegacyAudioBackend');

    const fallbackLocal = () => {
      // The classic launch animation is intentionally shown on every launcher
      // startup, matching the older app behavior from 93ee4a21.
      setShowWelcome(shouldShowWelcome(null, readWelcomeLocal()));
    };

    if (window.electronAPI?.onboardingGetFlags) {
      window.electronAPI.onboardingGetFlags()
        .then((flags) => {
          if (flags) {
            // 1. seenStartup no longer suppresses the classic black-logo launch
            // animation (the old app played it every launch); it now marks the
            // first-launch welcome as seen.
            setShowWelcome(shouldShowWelcome(flags, readWelcomeLocal()));

            // 2. seenModesOnboarding
            if (flags.seenModesOnboarding) {
              try { localStorage.setItem('natively_seen_modes_onboarding_v5', 'true'); } catch {}
            } else {
              try {
                const localSeen = localStorage.getItem('natively_seen_modes_onboarding_v5') === 'true';
                if (localSeen) {
                  window.electronAPI?.onboardingSetFlag?.('seenModesOnboarding', true).catch(() => {});
                }
              } catch {}
            }

            // 3. seenProfileOnboarding
            if (flags.seenProfileOnboarding) {
              try { localStorage.setItem('natively_seen_profile_onboarding_v1', 'true'); } catch {}
            } else {
              try {
                const localSeen = localStorage.getItem('natively_seen_profile_onboarding_v1') === 'true';
                if (localSeen) {
                  window.electronAPI?.onboardingSetFlag?.('seenProfileOnboarding', true).catch(() => {});
                }
              } catch {}
            }

            // 4. permsShown
            if (flags.permsShown) {
              try { localStorage.setItem('natively_perms_shown_v1', '1'); } catch {}
              // The orchestrator was told what localStorage said, before this
              // read landed. localStorage is per origin, so it can be empty
              // while the profile knows better: `npm run dev:agent` serves the
              // renderer on a new port every launch. Without this the card
              // opened on each such launch and said "You're all set".
              setOrchestratorUserState({ permsShown: true });
            } else {
              try {
                const localSeen = localStorage.getItem('natively_perms_shown_v1') === '1';
                if (localSeen) {
                  window.electronAPI?.onboardingSetFlag?.('permsShown', true).catch(() => {});
                }
              } catch {}
            }
          } else {
            fallbackLocal();
          }
        })
        .catch(() => {
          fallbackLocal();
        });
    } else {
      fallbackLocal();
    }

    // ── Onboarding orchestrator — push user-state patches ─────
    // The orchestrator owns scheduling; we just feed it the latest user state.
    if (isLauncherWindow || isDefault) {
      // Permissions state — first launch, then only when a required permission
      // needs attention (mac: mic/screen; Windows: mic). See permissionAttentionPolicy.mjs.
      const permsShown = localStorage.getItem('natively_perms_shown_v1') === '1';
      const seenModes = localStorage.getItem('natively_seen_modes_onboarding_v5') === 'true';
      const seenProfile = localStorage.getItem('natively_seen_profile_onboarding_v1') === 'true';

      // Pushed now, not after the check: on macOS the check can take seconds
      // (the Screen Recording probe races a 5 s deadline) and the card fires
      // 2 s after the launcher mounts. Waiting left the orchestrator on its
      // default permsShown=false, so a Mac with everything granted got the
      // card, which then read the grants itself and said "You're all set".
      setOrchestratorUserState({ permsShown, seenModesOnboarding: seenModes, seenProfileOnboarding: seenProfile });

      const maybeCheck = window.electronAPI?.checkPermissions;
      if (maybeCheck) {
        // How often the card was closed while a permission was still missing
        // (permissionsCardPolicy.mjs): it waits 7 days after a close and stops
        // coming back at launch after the third. Read alongside the check; an
        // unreadable record counts as never closed.
        const cardRecord = Promise.resolve(window.electronAPI?.permissionsCardGet?.()).catch(() => null);
        maybeCheck()
          .then(async (p) => {
            const record = await cardRecord;
            // Everything granted: a permission that breaks later starts afresh.
            if (requiredPermissionsGranted(p) && record && record.dismissals > 0) {
              window.electronAPI?.permissionsCardRecord?.('granted')?.catch?.(() => {});
            }
            setOrchestratorUserState({
              permissionsNeedAttention: startupPermissionsAttention(p, record, Date.now()),
            });
          })
          .catch(() => {});
      }

    }

    // Listen for open-settings-tab events from other windows (e.g. overlay Modes button)
    const removeOpenSettingsTab = window.electronAPI?.onOpenSettingsTab?.((tab: string) => {
      openSettingsExclusive(tab);
    });

    // Listen for meeting processing completion to trigger post-meeting ads
    const removeMeetingsListener = window.electronAPI?.onMeetingsUpdated?.(() => {
      console.log("[App.tsx] Meetings updated (processing finished), starting ad delay timer");
    });

    // Listen for Ollama Auto-Pull Progress
    let removeProgress: (() => void) | undefined;
    let removeComplete: (() => void) | undefined;
    if (window.electronAPI?.onOllamaPullProgress && window.electronAPI?.onOllamaPullComplete) {
      removeProgress = window.electronAPI.onOllamaPullProgress((data) => {
        setOllamaPullStatus('downloading');
        setOllamaPullPercent(data.percent || 0);
        setOllamaPullMessage(data.status || 'Downloading...');
      });

      removeComplete = window.electronAPI.onOllamaPullComplete(() => {
        setOllamaPullStatus('complete');
        setOllamaPullMessage('Local AI memory ready');
        setOllamaPullPercent(100);
        setTimeout(() => setOllamaPullStatus('idle'), 3000);
      });
    }

    // Ollama runtime errors (unreachable / no models installed, after the
    // fallback also failed). Main has always broadcast these on
    // 'ollama-error'; nothing consumed them, so the user saw a silent hang
    // (F-119). Reuses the pull-status banner's 'failed' state — declared in
    // the union since day one but never set.
    // Reset timer for the transient failure notice below. Held in the effect
    // scope so it can be cleared on unmount and re-armed on a second notice,
    // rather than leaking one uncancellable timer per event.
    let bannerResetTimer: ReturnType<typeof setTimeout> | undefined;
    const showTransientBannerFailure = (message: string) => {
      setOllamaPullStatus('failed');
      setOllamaPullMessage(message);
      if (bannerResetTimer) clearTimeout(bannerResetTimer);
      bannerResetTimer = setTimeout(() => {
        // Stand down ONLY if the banner is still showing this failure. A real
        // model pull may have started in the meantime and now owns the banner —
        // forcing 'idle' would wipe its progress while the download continues.
        setOllamaPullStatus(prev => (prev === 'failed' ? 'idle' : prev));
      }, 8000);
    };

    let removeOllamaError: (() => void) | undefined;
    if (window.electronAPI?.onOllamaError) {
      removeOllamaError = window.electronAPI.onOllamaError((data) => {
        showTransientBannerFailure(data.message || 'Local AI (Ollama) is unavailable.');
      });
    }

    let removeWarning: (() => void) | undefined;
    if (window.electronAPI?.onIncompatibleProviderWarning) {
      removeWarning = window.electronAPI.onIncompatibleProviderWarning((data) => {
        setIncompatibleWarning(data);
      });
    }

    // Embedding degradation notices (F-120): a fallback embedding provider or
    // a failed space persist silently degrades semantic search. Surfaced in
    // the corner notice beside the re-index progress, not the launcher's
    // centre pill: that pill never wraps, so this long a line pushed the
    // Start Natively button aside. Fallback fires once per meeting, so a burst
    // re-arms one timer rather than stacking notices.
    let embeddingNoticeTimer: ReturnType<typeof setTimeout> | undefined;
    let removeEmbeddingDegraded: (() => void) | undefined;
    if (window.electronAPI?.onEmbeddingDegraded) {
      removeEmbeddingDegraded = window.electronAPI.onEmbeddingDegraded((data) => {
        setEmbeddingNotice({ kind: data.kind, fallbackProvider: data.fallbackProvider });
        if (embeddingNoticeTimer) clearTimeout(embeddingNoticeTimer);
        embeddingNoticeTimer = setTimeout(() => setEmbeddingNotice(null), 8000);
      });
    }

    let removeReindexProgress: (() => void) | undefined;
    if (window.electronAPI?.onReindexProgress) {
      removeReindexProgress = window.electronAPI.onReindexProgress((phase, data) => {
        if (phase === 'started') {
          setReindexProgress({ done: 0, total: data.count ?? 0 });
        } else if (phase === 'progress') {
          setReindexProgress({ done: data.done ?? 0, total: data.total ?? 0 });
        } else if (phase === 'complete') {
          // On a full completion show 100%; on a partial bail (paused by continuous
          // live meetings — resumes next launch) reflect the actual done count rather
          // than forcing 100%. Either way, briefly show then dismiss.
          const total = data.total ?? 0;
          const done = data.partial ? (data.done ?? 0) : total;
          setReindexProgress({ done, total });
          setTimeout(() => setReindexProgress(null), 4000);
        }
      });
    }

    return () => {
      if (removeMeetingsListener) removeMeetingsListener();
      if (removeProgress) removeProgress();
      if (removeComplete) removeComplete();
      if (removeOllamaError) removeOllamaError();
      if (removeWarning) removeWarning();
      if (removeEmbeddingDegraded) removeEmbeddingDegraded();
      // Without this the pending reset can fire after unmount/remount and
      // clobber the banner state of the next mount.
      if (bannerResetTimer) clearTimeout(bannerResetTimer);
      if (embeddingNoticeTimer) clearTimeout(embeddingNoticeTimer);
      if (removeReindexProgress) removeReindexProgress();
      if (removeOpenSettingsTab) removeOpenSettingsTab();
    }
  }, []);

  // Listen for overlay opacity changes — scoped to overlay window only
  useEffect(() => {
    if (!isOverlayWindow) return;
    const removeOpacityListener = window.electronAPI?.onOverlayOpacityChanged?.((opacity) => {
      setOverlayOpacity(opacity);
    });
    return () => {
      if (removeOpacityListener) removeOpacityListener();
    };
  }, [isOverlayWindow]);

  // When the theme switches and no user preference is stored, reset to theme-aware default
  useEffect(() => {
    if (!isOverlayWindow || !window.electronAPI?.onThemeChanged) return;
    return window.electronAPI.onThemeChanged(() => {
      const stored = localStorage.getItem('natively_overlay_opacity');
      if (!stored) {
        setOverlayOpacity(getDefaultOverlayOpacity());
      }
    });
  }, [isOverlayWindow]);

  useEffect(() => {
    // Two propagation channels:
    //  1. `storage` event — fires within the same window when our own
    //     setMeetingInterfaceTheme() dispatches it (covers settings-pane → App
    //     state in the launcher).
    //  2. IPC `interface-theme:changed` broadcast — main relays the new theme
    //     to EVERY BrowserWindow, including the overlay. Without this the
    //     overlay holds a stale theme value across hide/show cycles, which
    //     yielded the half-painted UI on next meeting start.
    const handleStorage = () => setMeetingInterfaceThemeState(getMeetingInterfaceTheme());
    window.addEventListener('storage', handleStorage);
    const unsubscribeIpc = window.electronAPI?.onMeetingInterfaceThemeChanged?.((theme) => {
      const valid: MeetingInterfaceTheme[] = ['default', 'liquid-glass', 'modern', 'lavender'];
      if (valid.includes(theme as MeetingInterfaceTheme)) {
        setMeetingInterfaceThemeState(theme as MeetingInterfaceTheme);
      }
    });
    return () => {
      window.removeEventListener('storage', handleStorage);
      unsubscribeIpc?.();
    };
  }, []);


  // Handlers
  const handleReindex = async () => {
    if (window.electronAPI?.reindexIncompatibleMeetings) {
      setReindexPending(incompatibleWarning?.count ?? 0);
      setIncompatibleWarning(null);
      try {
        await window.electronAPI.reindexIncompatibleMeetings();
      } finally {
        // Resolves once the re-index is over (or failed to start): from here
        // the progress events alone keep the card open.
        setReindexPending(null);
      }
    }
  };

  // A notification can link the new session to an existing calendar event.
  const handleStartMeeting = async (calendar?: { title: string; calendarEventId: string }) => {
    const linked = calendar && typeof calendar === 'object' && typeof calendar.calendarEventId === 'string' ? calendar : undefined;
    try {
      // The saved microphone and speaker, as Resume asks for them too
      // (lib/startMeetingRequest.ts: drops Natively's own tap aggregate saved
      // as a microphone, and 'sck' only on macOS with the experimental switch).
      const { inputDeviceId, outputDeviceId } = savedMeetingAudio();

      const meetingRetention = await window.electronAPI.getMeetingRetention?.().catch(() => 'forever');
      const result = await window.electronAPI.startMeeting({
        audio: { inputDeviceId, outputDeviceId },
        doNotPersist: meetingRetention === 'never',
        ...(linked ? { title: linked.title, calendarEventId: linked.calendarEventId, source: 'calendar' } : {}),
      });
      if (result.success) {
        analytics.trackMeetingStarted();
        // Window swap happens inside main's startMeeting() now (before the
        // meeting-state broadcast) to avoid a blue→green CTA flash on the
        // launcher. No follow-up setWindowMode IPC needed here.
      } else {
        console.error("Failed to start meeting:", result.error);
        // A mic-permission denial aborts the meeting before the overlay (which
        // hosts the in-meeting audio banner) is ever shown — so the user is
        // left on the launcher with nothing actionable. Re-open the permissions
        // card, which checks live mic/screen status, re-requests the mic, and
        // deep-links to System Settings. This is the recoverable surface for
        // the "I press Start Natively and nothing happens" report.
        if (result.code === 'mic-permission-denied') {
          // Route through the orchestrator: mark permissions as needing
          // attention so the permissions stage becomes re-eligible. The user
          // asked for a meeting, so neither a put-off card nor this launch's
          // one-card limit holds it back.
          setOrchestratorUserState({ permissionsNeedAttention: true, permissionsRecoveryRequested: true });
        }
      }
    } catch (err) {
      console.error("Failed to start meeting:", err);
      // Defense-in-depth: today the start-meeting IPC handler catches and
      // resolves {success:false, code}, so a mic denial lands in the else
      // branch above. If the call ever rejects instead, Electron preserves the
      // serialized error .code across ipcRenderer.invoke — keep the recovery
      // working so the denial never regresses to a silent failure.
      if ((err as { code?: string })?.code === 'mic-permission-denied') {
        setOrchestratorUserState({ permissionsNeedAttention: true, permissionsRecoveryRequested: true });
      }
    }
  };

  const startMeetingRef = useRef(handleStartMeeting);
  startMeetingRef.current = handleStartMeeting;
  // A notification's Start (a detected call, the calendar reminder) arrives from
  // main the same way and takes the same path; it may name no event.
  useEffect(() => {
    const start = async (req: { title?: string; calendarEventId?: string }, from: string) => {
      if (await window.electronAPI?.getMeetingActive?.().catch(() => false)) return;
      setIsSettingsOpen(false);
      // What the Launcher's button does before it starts one (Launcher.tsx CTA).
      emitOrchestratorEvent({ type: 'turn:done', surface: 'meeting' });
      void startMeetingRef.current(typeof req.calendarEventId === 'string' ? { title: String(req.title || ''), calendarEventId: req.calendarEventId } : undefined);
      analytics.trackCommandExecuted(from);
    };
    const offRequest = window.electronAPI?.onMeetingStartRequest?.((req) => {
      void start(req, req.via === 'reminder' ? 'start_natively_from_reminder' : 'start_natively_from_detection');
    });
    return () => offRequest?.();
  }, []);

  // The pill's Stop is ended in main (it used to round-trip through this
  // renderer, so a busy or reloading overlay delayed or dropped it); main then
  // tells this window the meeting ended. Only the local bookkeeping runs here.
  const handleMeetingEnded = () => {
    console.log("[App.tsx] meeting ended from the pill");
    analytics.trackMeetingEnded();
  };

  // What the overlay paints for the pick: Default is Lavender.
  const paintedInterfaceTheme = resolveMeetingInterfaceTheme(meetingInterfaceTheme, isLight ? 'light' : 'dark');
  const interfaceThemeAttribute = paintedInterfaceTheme === 'default' ? undefined : paintedInterfaceTheme;

  // Render Logic
  if (isCropperWindow) {
    return (
      <React.Suspense fallback={<div className="w-screen h-screen bg-transparent" />}>
        <CropperWindow />
      </React.Suspense>
    );
  }

  if (isSettingsWindow) {
    return (
      <ErrorBoundary context="SettingsPopup">
        <div className="h-full min-h-0 w-full" data-interface-theme={interfaceThemeAttribute}>
          <QueryClientProvider client={queryClient}>
            <ToastProvider>
              <SettingsPopup />
              <ToastViewport />
            </ToastProvider>
          </QueryClientProvider>
        </div>
      </ErrorBoundary>
    );
  }

  // --- OVERLAY AUX WINDOWS (pill / resize toggle) ---
  // Deliberately minimal: no providers, no banners — just the floating chrome.
  // State arrives over the 'overlay-ui-state' broadcast; geometry/visibility
  // are owned by WindowHelper.
  if (isOverlayPillWindow) {
    return (
      <ErrorBoundary context="OverlayPill">
        <OverlayPillWindow />
      </ErrorBoundary>
    );
  }
  if (isOverlayToggleWindow) {
    return (
      <ErrorBoundary context="OverlayToggle">
        <OverlayToggleWindow />
      </ErrorBoundary>
    );
  }

  if (isModelSelectorWindow) {
    return (
      <ErrorBoundary context="ModelSelector">
        <div
          className="h-full min-h-0 w-full overflow-hidden"
          data-interface-theme={interfaceThemeAttribute}
        >
          <QueryClientProvider client={queryClient}>
            <ToastProvider>
              <ModelSelectorWindow />
              <ToastViewport />
            </ToastProvider>
          </QueryClientProvider>
        </div>
      </ErrorBoundary>
    );
  }

  // --- OVERLAY WINDOW (Meeting Interface) ---
  if (isOverlayWindow) {
    return (
      <ErrorBoundary context="Overlay">
        <div className="w-full h-full relative overflow-hidden bg-transparent">
          <QueryClientProvider client={queryClient}>
            <ToastProvider>
              <div
                style={{
                  ['--overlay-opacity' as '--overlay-opacity']: String(overlayOpacity),
                  transition: 'background-color 75ms ease, border-color 75ms ease, box-shadow 75ms ease'
                } as React.CSSProperties}
              >
                <HindsightStatusBanner />
                {/* fallback={null}: the overlay window is transparent, so
                    anything painted while the chunk loads would flash. */}
                <React.Suspense fallback={null}>
                  <NativelyInterface
                    onMeetingEnded={handleMeetingEnded}
                    overlayOpacity={overlayOpacity}
                    interfaceTheme={paintedInterfaceTheme}
                  />
                </React.Suspense>
              </div>
              <ToastViewport />
            </ToastProvider>
          </QueryClientProvider>
        </div>
      </ErrorBoundary>
    );
  }

  // --- LAUNCHER WINDOW (Default) ---
  // Renders if window=launcher OR no param
  return (
    <ErrorBoundary context="Launcher">
    <div className="h-full min-h-0 w-full relative bg-transparent">
      {/* BOOT BACKDROP (Windows/Linux only) — the one thing that paints the
          window while nothing else does. The launcher is created transparent
          with a TRANSPARENT native backgroundColor off-mac (WindowHelper's
          createWindow) so the 16px CSS corner radius isn't painted over by a
          square opaque rect. That left the splash→launcher handoff with
          nothing behind it: AnimatePresence renders both children at once, so
          for ~0.6s the exiting splash (opacity→0) and the entering launcher
          (opacity 0→1, scale .99→1, y 8→0) are BOTH part-transparent and the
          window showed the desktop straight through — "everything goes
          transparent, then the launcher appears". The entering launcher's
          scale/translate also leave the window's edges bare for that whole
          animation, so fixing the opacity alone would not cover it.

          This restores exactly what the opaque native backgroundColor used to
          cover, but INSIDE body's rounded clip, so the corners survive.

          macOS is excluded deliberately: there the window keeps its opaque
          black backgroundColor (the OS rounds the frame itself) and
          'under-window' vibrancy paints the material behind the UI — a black
          layer here would sit on top of that material and kill it.

          data-opacity-preview-surface so the Interface Opacity live preview
          hides this along with every other opaque surface; without it the
          preview would show black instead of the real desktop on Windows.
          -z-10 keeps it beneath every sibling no matter what framer-motion
          leaves on their transform (a transformed element paints with the
          positioned group, an untransformed one does not — DOM order alone is
          not a stable answer here). */}
      {!isMac && (
        <div
          data-opacity-preview-surface=""
          aria-hidden="true"
          className="absolute inset-0 -z-10 bg-[#000000] pointer-events-none"
        />
      )}
      {/* data-opacity-preview-surface: queried (via querySelectorAll, not by
          id — there are two separate blocks below) by SettingsOverlay's
          startPreviewingOpacity/stopPreviewingOpacity so the Interface
          Opacity live-preview hides every global banner/toast/modal along
          with #launcher-container, instead of leaving whichever one happens
          to be visible (update/quota banners, onboarding toasts, ad
          promos) painted opaque on top of the "transparent" preview. */}
      {!isolateGlobalSurfaces && showHindsightBanner && (
        <div data-opacity-preview-surface="">
          <HindsightStatusBanner variant="floating-card" />
        </div>
      )}
      <AnimatePresence>
        {showStartup || showWelcome === null ? (
          <motion.div
            key="startup"
            // Laid OVER the page, not in its flow. As an `h-full` block it pushed
            // whatever replaced it a full window-height down until it unmounted,
            // so the splash faded to black and the launcher then cut in, already
            // at the end of an entrance nobody saw. Out of the flow, the launcher
            // (or the welcome) is laid out underneath from the moment the splash
            // is dismissed. z-[100] keeps the splash in front of it until the
            // black has lifted.
            className="absolute inset-0 z-[100]"
            // The splash draws its own entrance and exit: the window is already
            // black, and on the way out the logo leaves on the black, which then
            // lifts off the launcher. So this layer animates nothing visible.
            // It only keeps the splash mounted until that exit has ended
            // (EXIT_MS in splashTimeline.ts), and stops it taking clicks at once.
            initial={false}
            exit={{ opacity: 0, pointerEvents: "none", transition: { opacity: { delay: EXIT_MS / 1000, duration: 0.05 } } }}
          >
            <StartupSequence onComplete={dismissStartup} />
          </motion.div>
        ) : showWelcome ? (
          <motion.div
            key="welcome"
            className="h-full w-full"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: { duration: 0.4, ease: [0.22, 1, 0.36, 1] } }}
            exit={{ opacity: 0, scale: 0.99, pointerEvents: "none", transition: { duration: 0.35, ease: [0.22, 1, 0.36, 1] } }}
          >
            <WelcomeFlow onDone={finishWelcome} />
          </motion.div>
        ) : (
          <motion.div
            key="main"
            className="h-full w-full"
            // After the splash the launcher lands (landLauncher); otherwise:
            ref={launcherLands ? landLauncher : undefined}
            initial={launcherLands ? false : { opacity: 0, scale: 0.99, y: 8 }} // "Linear" style entry: slightly down and scaled down
            animate={launcherLands ? undefined : { opacity: 1, scale: 1, y: 0 }} // Slide up and snap to place
            transition={{
              duration: 0.6,
              ease: [0.19, 1, 0.22, 1], // Expo-out: snappy start, smooth landing
            }}
            onAnimationComplete={reportRevealComplete}
          >
            <QueryClientProvider client={queryClient}>
              <ToastProvider>
                <div id="launcher-container" className="h-full w-full relative">
                  <Launcher
                    request={launcherRequest}
                    onStartMeeting={handleStartMeeting}
                    onOpenSettings={(tab = 'general') => openSettingsExclusive(tab)}
                    ollamaPullStatus={ollamaPullStatus}
                    ollamaPullPercent={ollamaPullPercent}
                    ollamaPullMessage={ollamaPullMessage}
                  />
                </div>
                <SettingsOverlay
                  isOpen={isSettingsOpen}
                  onClose={() => {
                    setIsSettingsOpen(false);
                  }}
                  initialTab={settingsNav.tab}
                  initialTabSeq={settingsNav.seq}
                  onOpenSearch={openLauncherSearch}
                  onOpenMeeting={openLauncherMeeting}
                />
                <ToastViewport />
              </ToastProvider>
            </QueryClientProvider>
          </motion.div>
        )}
      </AnimatePresence>


      {/* Provider change, re-index and degraded search: one notice in the bottom-right corner. */}
      <ProviderChangeNotice
        open={isDefault && (!!incompatibleWarning || !!reindexShown || !!embeddingNotice)}
        warning={incompatibleWarning}
        progress={reindexShown}
        degraded={embeddingNotice}
        onDismiss={() => setIncompatibleWarning(null)}
        onReindex={handleReindex}
      />

      <div data-opacity-preview-surface="">
        {!isolateGlobalSurfaces && <UpdateBanner canOpen={updateCardMayOpen} claimSlot={claimUpdateSlot} releaseSlot={releaseUpdateSlot} />}
        {/* A call was detected: Start / Not now, and the countdown when Start automatically is on. */}
        {!isolateGlobalSurfaces && (isLauncherWindow || isDefault) && <MeetingOfferToast />}
        {/* The running trial's clock and its two allowances, on Home only. */}

        {/* Orchestrated onboarding toasters (single-slot, controlled by OnboardingOrchestrator) */}
        {/* Not under the first-launch welcome: its cards follow Get started. */}
        {!isolateOnboarding && showWelcome === false && (
          <OrchestratorProvider>
            <OrchestratedToasterHost />
          </OrchestratorProvider>
        )}
        {/* The first-run guide's launcher steps (1 and 5), after the Plans card. */}
        {!isolateOnboarding && showWelcome === false && (isLauncherWindow || isDefault) && (
          <LauncherGuide onOpenSettings={openSettingsExclusive} onOpenMeeting={openLauncherMeeting} onShowHome={openLauncherHome} />
        )}


      </div>
    </div>
    </ErrorBoundary>
  )
}

export default App
