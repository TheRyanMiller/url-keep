import { useState } from "react";
import { hapticsEnabled, hapticsSupport, setHapticsEnabled, switchHaptic } from "../haptics";
import { useTheme, type ThemePreference } from "../theme";
import { Segmented } from "../ui";
import { Section, SettingSwitch } from "./controls";

const THEMES: ReadonlyArray<{ value: ThemePreference; label: string }> = [
  { value: "system", label: "system" },
  { value: "light", label: "light" },
  { value: "dark", label: "dark" },
];

export function AppearanceSettings() {
  const { preference, setPreference } = useTheme();
  const [haptics, setHaptics] = useState(hapticsEnabled);

  return (
    <Section title="appearance">
      <div className="setting-row">
        <span>theme</span>
        <Segmented label="theme" onChange={setPreference} options={THEMES} value={preference} />
      </div>
      {hapticsSupport() ? (
        <SettingSwitch
          checked={haptics}
          label="haptic feedback"
          onChange={(enabled) => {
            setHapticsEnabled(enabled);
            setHaptics(enabled);
            if (enabled) switchHaptic();
          }}
        />
      ) : null}
    </Section>
  );
}
