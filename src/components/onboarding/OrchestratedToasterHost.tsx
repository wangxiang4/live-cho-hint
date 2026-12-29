/**
 * OrchestratedToasterHost — single-slot renderer for the onboarding orchestrator.
 *
 * Mounted once at the App.tsx root (in the launcher render path). Reads
 * `activeToasterId` from the orchestrator state and renders exactly one toaster
 * component. Single-slot invariant is enforced by the orchestrator; this host
 * just dispatches.
 */

import React, { useEffect, useSyncExternalStore } from 'react';
// Explicit `.ts` extension is load-bearing — see App.tsx's import of the
// same module for why (Vite resolves the sibling orchestrator.mjs test
// companion first on an unqualified specifier, silently loading a no-op
// stub whose getSnapshot() is not referentially stable and infinite-loops
// useSyncExternalStore below).
import { getOrchestrator, type OrchestratorEvent, type UserState } from '../../lib/onboarding/orchestrator.ts';
import { PermissionsToaster } from './PermissionsToaster';
import { createOrchestratorEventChannel } from '../../lib/onboarding/orchestratorEventChannel.mjs';

// ─── Event channel ────────────────────────────────────────────────

// Events sent before the provider mounts are kept and handed over when it
// does: the Launcher's 'launcher:mounted' arrives first in the commit that
// mounts both after Welcome (orchestratorEventChannel.mjs).
const channel = createOrchestratorEventChannel<OrchestratorEvent>();

export function emitOrchestratorEvent(e: OrchestratorEvent): void {
  channel.emit(e);
}

export function setUserState(patch: Partial<UserState>): void {
  const orch = getOrchestrator();
  orch.setUserState(patch);
}

// ─── Provider ─────────────────────────────────────────────────────

interface ProviderProps {
  children: React.ReactNode;
}

export const OrchestratorProvider: React.FC<ProviderProps> = ({ children }) => {
  const orch = getOrchestrator();

  useEffect(() => {
    return channel.attach(orch.emit.bind(orch));
  }, [orch]);

  // Hand the App's launcher/event channels through the orchestrator.
  // (Mount/unmount events come from Launcher via emitOrchestratorEvent.)
  return <>{children}</>;
};

// ─── Host ─────────────────────────────────────────────────────────

export const OrchestratedToasterHost: React.FC = () => {
  const orch = getOrchestrator();
  // Stable subscribe/snapshot refs — .bind() would re-allocate every render.
  const orchSubscribe = React.useCallback((cb: () => void) => orch.subscribe(cb), [orch]);
  const orchSnapshot = React.useCallback(() => orch.getSnapshot(), [orch]);
  const state = useSyncExternalStore(orchSubscribe, orchSnapshot);
  const activeId = state.activeToasterId;
  const forced = state.forcedToasterId === activeId;

  // Funnel: the permissions step of getting started. It is not a card in the
  // ledger, so it is reported here: shown when it comes up, completed when the
  // user closes it. A forced (dev) showing reports nothing, like the ledger.
  useEffect(() => {
    if (activeId === 'permissions' && !forced) {
      window.electronAPI?.funnelTrack?.('onboarding_stage', { stage: 'permissions', action: 'shown' })?.catch?.(() => {});
    }
  }, [activeId, forced]);

  // Development-only native-OOM bisection. Keep orchestration/state updates
  // alive but exclude every visible onboarding modal, which distinguishes the
  // host's scheduling work from the currently-active modal implementation.
  if (import.meta.env.DEV && new URLSearchParams(window.location.search).get('isolate') === 'no-modals') {
    return null;
  }

  if (activeId !== 'permissions') return null;
  // Dev-only native-OOM bisection: keep the orchestrator and every later
  // stage active while excluding only the permissions card's animated,
  // backdrop-filter-heavy visual guide.
  if (import.meta.env.DEV && new URLSearchParams(window.location.search).get('isolate') === 'permissions-toaster') {
    return null;
  }
  return (
    <PermissionsToaster
      isOpen={true}
      onDismiss={() => {
        // Write the legacy flag so future launches don't re-show on first
        // launch. A permission that later breaks (either platform) is
        // detected via checkPermissions and re-triggers via the
        // permissionsNeedAttention user-state.
        try { localStorage.setItem('natively_perms_shown_v1', '1'); } catch {}
        window.electronAPI?.onboardingSetFlag?.('permsShown', true).catch(() => {});
        // Reflect permsShown in the live orchestrator user-state *now*.
        // Without this, `permsShown` stays false in-session (it is only
        // re-read from localStorage on the next App.tsx effect / relaunch),
        // so stageCatalog's `skipWhen: permsShown && !permissionsNeedAttention` never
        // becomes true and the RAF drain loop re-raises this toaster on the
        // very next frame — making the X button appear to do nothing.
        orch.setUserState({ permsShown: true });
        // Counted in main: after a close the card waits 7 days to come
        // back at launch, and after the third it stops (permissionsCardPolicy.mjs).
        // Granting everything clears it at the next launch check (App.tsx).
        if (!forced) window.electronAPI?.permissionsCardRecord?.('dismissed')?.catch?.(() => {});
        if (!forced) window.electronAPI?.funnelTrack?.('onboarding_stage', { stage: 'permissions', action: 'completed' })?.catch?.(() => {});
        orch.markDismissed('permissions');
      }}
    />
  );
};
