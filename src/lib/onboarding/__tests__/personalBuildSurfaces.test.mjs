import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { STAGES } from '../stageCatalog.ts';
import { forcedCardFromQuery } from '../devOverrides.ts';
import { applyOutcome, emptyLedger, msUntilCardAllowed } from '../../cards/cardPolicy.mjs';

test('only permission recovery remains in the launcher card scheduler', () => {
  assert.deepEqual(STAGES.map(stage => stage.id), ['permissions']);
  const [permission] = STAGES;
  assert.equal(permission.skipWhen({ permsShown: true, permissionsNeedAttention: false }), true);
  assert.equal(permission.reEligibility({ permissionsNeedAttention: true }), true);
  assert.equal(permission.bypassesLaunchCap({ permissionsRecoveryRequested: true }), true);
});

test('old paid and remote campaign cards cannot be scheduled or revived by a dev URL', () => {
  const now = Date.now();
  const ledger = emptyLedger(now);
  for (const id of ['plans', 'natively_api_new', 'natively_api_existing', 'profile_ad', 'jd_ad', 'max_ultra', 'xmas_sale', 'newyear_sale', 'purchase_reason', 'server_notice']) {
    assert.equal(msUntilCardAllowed(ledger, id, now), null);
    assert.throws(() => applyOutcome(ledger, id, 'shown', now), /unknown card/);
    assert.equal(forcedCardFromQuery('?forceCard=' + id), null);
  }
  assert.equal(forcedCardFromQuery('?forceAd=profile'), null);
  assert.equal(forcedCardFromQuery('?forceCard=permissions'), 'permissions');
});

test('the launcher has no calendar promotion and retains its meeting entry point', () => {
  const launcher = readFileSync(new URL('../../../components/Launcher.tsx', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../../../App.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(launcher, /UpcomingCalendarCard|FeatureSpotlight|calendarRefresh/);
  assert.match(launcher, /onStartMeeting\(/);
  assert.match(app, /<UpdateBanner\b/);
  assert.doesNotMatch(app, /<TrialMeterToaster\b|<CheckoutHelpPrompt\b|<KeyArrivalPrompt\b/);
});

test('the calendar page is gone and the meeting controls are reachable in General', () => {
  const overlay = readFileSync(new URL('../../../components/SettingsOverlay.tsx', import.meta.url), 'utf8');
  const controls = readFileSync(new URL('../../../components/settings/MeetingSettings.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(overlay, /CalendarSettings|setActiveTab\('calendar'\)/);
  assert.match(overlay, /activeTab === 'general'[\s\S]*?<MeetingSettings \/>/);
  for (const method of ['setMeetingDetectionEnabled', 'setMeetingAutoStartEnabled', 'setMeetingAutoStopEnabled', 'setScreenShareSnapshots']) {
    assert.ok(controls.includes(method));
  }
});
