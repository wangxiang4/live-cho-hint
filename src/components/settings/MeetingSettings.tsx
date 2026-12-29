import { useEffect, useRef, useState } from 'react';
import { PhoneOff, Play, ScreenShare, Video } from 'lucide-react';
import { useT } from '../../i18n';
import { SettingsRow, SettingsSwitch } from './SettingsRow';

function useMeetingToggle(
  read?: () => Promise<boolean>,
  write?: (value: boolean) => Promise<{ success: boolean }>,
) {
  const [value, setValue] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);

  useEffect(() => {
    let active = true;
    read?.().then((current) => { if (active) setValue(current); }).catch(() => {});
    return () => { active = false; };
  }, [read]);

  async function toggle() {
    if (value === null || !write || pending.current) return;
    pending.current = true;
    setSaving(true);
    try {
      const result = await write(!value);
      if (result.success) setValue(!value);
    } catch (error) {
      console.warn('[Settings] Could not save meeting setting', error);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return { checked: value === true, disabled: value === null || !write || saving, onChange: toggle };
}

export function MeetingSettings() {
  const t = useT();
  const api = window.electronAPI;
  const detect = useMeetingToggle(api?.getMeetingDetectionEnabled, api?.setMeetingDetectionEnabled);
  const start = useMeetingToggle(api?.getMeetingAutoStartEnabled, api?.setMeetingAutoStartEnabled);
  const stop = useMeetingToggle(api?.getMeetingAutoStopEnabled, api?.setMeetingAutoStopEnabled);
  const snapshots = useMeetingToggle(api?.getScreenShareSnapshots, api?.setScreenShareSnapshots);

  return (
    <>
      <SettingsRow
        icon={<Video size={20} />}
        title={t('Detect meetings')}
        description={t('Offers to start Natively when a call begins in Zoom, Teams, Meet, Webex, Slack or another call app.')}
        control={<SettingsSwitch {...detect} label={t('Detect meetings')} />}
      />
      <SettingsRow
        icon={<Play size={20} />}
        title={t('Start automatically')}
        description={t('Starts Natively 10 seconds after a call is detected, unless you press Not now.')}
        control={<SettingsSwitch {...start} checked={detect.checked && start.checked} disabled={detect.disabled || !detect.checked || start.disabled} label={t('Start automatically')} />}
      />
      <SettingsRow
        icon={<PhoneOff size={20} />}
        title={t('End meetings automatically when the call ends')}
        description={t('Stops Natively and writes your notes when you leave the call, or after 15 minutes with nothing said. With Undetectable on, it waits 30 minutes and ends quietly, without opening Natively.')}
        control={<SettingsSwitch {...stop} label={t('End meetings automatically when the call ends')} />}
      />
      <SettingsRow
        icon={<ScreenShare size={20} />}
        title={t('Snapshot shared screens')}
        description={t('When someone else shares their screen in Zoom or Teams, Natively takes a picture every 10 seconds and adds what it shows to your notes, using your vision model. Never while you present, and paused while Undetectable is on. Get consent from the people in the meeting first.')}
        control={<SettingsSwitch {...snapshots} label={t('Snapshot shared screens')} />}
      />
    </>
  );
}
