import type { StageConfig, ToasterId } from './orchestrator';

export const STAGE_ORDER: ToasterId[] = ['permissions'];

export const STAGES: StageConfig[] = [
  {
    id: 'permissions',
    order: 1,
    onceEver: false, // comes back while a required permission needs attention
    triggers: {
      requiresHomepageMounted: true,
      requiresHomepageDuration: 2_000,
      requiresForeground: true,
      requiresMeetingInactive: true,
    },
    skipWhen: (s) =>
      // Skip if fully resolved
      (s.permsShown && !s.permissionsNeedAttention),
    reEligibility: (s) => s.permissionsNeedAttention,
    reopensWhenReEligible: true,
    // A meeting that could not start for a missing permission: this card is
    // the way out, even after this launch's one card.
    bypassesLaunchCap: (s) => s.permissionsRecoveryRequested,
  },
];
