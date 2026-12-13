import { useEffect, useId, useState } from "react";
import {
  clearOfflineAudio,
  getAudioSettings,
  getOfflineAudioUsage,
  updateAudioSettings,
} from "../audio/offline-audio";
import { OFFLINE_AUDIO_LIMITS, type AudioSettings } from "../offline/db";
import { toast } from "../toast";
import { ConfirmButton, Section, SettingSwitch } from "./controls";

function megabytes(bytes: number): string {
  const megabytes = Math.round(bytes / (1024 * 1024));
  return megabytes >= 1024 && megabytes % 1024 === 0 ? `${megabytes / 1024} GB` : `${megabytes} MB`;
}

export function OfflineAudioSettings() {
  const [settings, setSettings] = useState<AudioSettings | null>(null);
  const [usage, setUsage] = useState({ bytes: 0, count: 0 });
  const limitId = useId();

  const refresh = async () => {
    setSettings(await getAudioSettings());
    setUsage(await getOfflineAudioUsage());
  };

  useEffect(() => {
    void refresh();
  }, []);

  if (!settings) return <Section busy title="offline audio" />;
  return (
    <Section
      info="Generating audio sends the article text to the narration provider, which stores the recording."
      title="offline audio"
    >
      <SettingSwitch
        about="About offline audio storage"
        checked={settings.enabled}
        description="Requested narration downloads to this device for offline listening and counts toward the storage limit below."
        label="keep requested audio on this device"
        onChange={async (enabled) => {
          setSettings(await updateAudioSettings({ enabled }));
          await refresh();
        }}
      />
      <div className="setting-row">
        <span className="setting-copy">
          <label htmlFor={limitId}>storage limit</label>
          <small id={`${limitId}-usage`}>
            {megabytes(usage.bytes)} used · {usage.count} {usage.count === 1 ? "file" : "files"}
          </small>
        </span>
        <select
          aria-describedby={`${limitId}-usage`}
          id={limitId}
          value={settings.byte_limit}
          onChange={async (event) => {
            setSettings(await updateAudioSettings({ byte_limit: Number(event.target.value) }));
            await refresh();
          }}
        >
          {OFFLINE_AUDIO_LIMITS.map((limit) => (
            <option key={limit} value={limit}>
              {megabytes(limit)}
            </option>
          ))}
        </select>
      </div>
      {usage.count > 0 ? (
        <div>
          <ConfirmButton
            confirmLabel="confirm clear"
            label="clear audio"
            onConfirm={async () => {
              await clearOfflineAudio();
              await refresh();
              toast("audio cleared");
            }}
          />
        </div>
      ) : null}
    </Section>
  );
}
