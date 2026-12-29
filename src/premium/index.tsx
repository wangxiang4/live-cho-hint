/**
 * Premium Module Loader
 *
 * Uses Vite's import.meta.glob to optionally load premium components
 * from the premium/ directory. If the premium/ folder is removed
 * (source-available build), the globs return empty objects and no-op
 * fallbacks are used instead. No build errors.
 */
import React from 'react';

// ─── No-op fallbacks ────────────────────────────────────────────────
const NullComponent: React.FC<any> = () => null;

// ─── Glob-import premium modules (empty {} when premium/ is absent) ──
const _profileVis = import.meta.glob<any>(
  '../../premium/src/ProfileVisualizer.tsx',
  { eager: true }
);
const _negotiationCard = import.meta.glob<any>(
  '../../premium/src/NegotiationCoachingCard.tsx',
  { eager: true }
);

const _modesSettings = import.meta.glob<any>(
  '../../premium/src/ModesSettings.tsx',
  { eager: true }
);



const _roleInsight = import.meta.glob<any>(
  '../../premium/src/RoleInsightPanel.tsx',
  { eager: true }
);


// ─── Helper ──────────────────────────────────────────────────────────
function get<T>(mods: Record<string, any>, name: string, fallback: T): T {
  const mod = Object.values(mods)[0];
  return mod?.[name] ?? fallback;
}

// ─── Exports (always safe to import) ─────────────────────────────────
export const ProfileVisualizer: React.FC<any> =
  get(_profileVis, 'ProfileVisualizer', NullComponent);
/** Profile Intelligence's premium parts are in this build (premium/ checked out). Without them its panel shows the gate pointing to the official build. */
export const PROFILE_INTELLIGENCE_AVAILABLE = Object.keys(_profileVis).length > 0;
/** premium/ is in this build. False in a build from the public repository alone ("unofficial build"): no Pro feature can be activated there. */
export const PREMIUM_IN_BUILD = PROFILE_INTELLIGENCE_AVAILABLE || Object.keys(_modesSettings).length > 0;

export const NegotiationCoachingCard: React.FC<any> =
  get(_negotiationCard, 'NegotiationCoachingCard', NullComponent);

export const ModesSettings: React.FC<any> =
  get(_modesSettings, 'default', NullComponent);
/** The Modes Manager is in this build (premium/ checked out). Without it, settings/ModesSettings shows ModesCoreGate. */
export const MODES_SETTINGS_AVAILABLE = Object.keys(_modesSettings).length > 0;

export const RoleInsightPanel: React.FC<any> =
  get(_roleInsight, 'RoleInsightPanel', NullComponent);
