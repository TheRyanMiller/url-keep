import { useEffect, useId, useState } from "react";
import {
  clearOfflineAudio,
  getAudioSettings,
  getOfflineAudioUsage,
  updateAudioSettings,
} from "../audio/offline-audio";
import { OFFLINE_AUDIO_LIMITS, type AudioSettings } from "../offline/db";
import { useTransitionHold } from "../screen-transition";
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

  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  useTransitionHold(!settings && busy);

  async function refresh() {
    try {
      const [next, usage] = await Promise.all([getAudioSettings(), getOfflineAudioUsage()]);
      setSettings(next);
      setUsage(usage);
    } catch {
      setError("couldn’t read audio storage");
    } finally {
      setBusy(false);
    }
  }

  async function change(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch {
      setError("couldn’t update audio storage");
    }
    await refresh();
  }

  useEffect(() => {
    void refresh();
  }, []);

  if (!settings)
    return (
      <Section busy={busy} title="offline audio">
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </Section>
    );
  return (
    <Section
      info="Generating audio sends the article text to the narration provider, which stores the recording."
      title="offline audio"
    >
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <SettingSwitch
        disabled={busy}
        about="About offline audio storage"
        checked={settings.enabled}
        description="Requested narration downloads to this device for offline listening and counts toward the storage limit below."
        label="Save audio offline"
        onChange={(enabled) => void change(() => updateAudioSettings({ enabled }))}
      />
      <div className="setting-row">
        <span className="setting-copy">
          <label htmlFor={limitId}>Storage limit</label>
          <small id={`${limitId}-usage`}>
            {megabytes(usage.bytes)} used · {usage.count} {usage.count === 1 ? "file" : "files"}
          </small>
          {usage.bytes > 0 && <progress aria-label="Audio storage used" value={usage.bytes} max={settings.byte_limit} />}
        </span>
        <select
          aria-describedby={`${limitId}-usage`}
          id={limitId}
          value={settings.byte_limit}
          disabled={busy}
          onChange={(event) => {
            const byte_limit = Number(event.target.value);
            void change(() => updateAudioSettings({ byte_limit }));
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
            disabled={busy}
            onConfirm={() =>
              void change(async () => {
                await clearOfflineAudio();
                toast("audio cleared");
              })
            }
          />
        </div>
      ) : null}
    </Section>
  );
}
