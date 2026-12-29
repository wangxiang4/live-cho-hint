import type { ToasterId } from './orchestrator.ts';

export function forcedCardFromQuery(search: string): ToasterId | null {
  return new URLSearchParams(search).get('forceCard') === 'permissions' ? 'permissions' : null;
}
