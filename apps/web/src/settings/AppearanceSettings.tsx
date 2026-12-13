import { useState } from "react";
import { hapticsEnabled, hapticsSupport, setHapticsEnabled, switchHaptic } from "../haptics";
import { PalettePicker } from "../PalettePicker";
import { styles, useTheme, type Style, type ThemePreference } from "../theme";
import { TypefacePicker } from "../TypefacePicker";
import { Segmented } from "../ui";
import { Section, SettingSwitch } from "./controls";

const styleOptions = (Object.keys(styles) as Style[]).map((value) => ({ value, label: value }));
const modes: ReadonlyArray<{ value: ThemePreference; label: string }> = [
  { value: "system", label: "system" },
  { value: "light", label: "light" },
  { value: "dark", label: "dark" },
];

export function AppearanceSettings() {
  const { preference, setPreference, style, setStyle, compact, setCompact } = useTheme();
  const [haptics, setHaptics] = useState(hapticsEnabled);

  return (
    <Section title="appearance">
      <div className="setting-row appearance-row">
        <span>style</span>
        <Segmented label="style" onChange={setStyle} options={styleOptions} value={style} />
      </div>
      <div className="setting-row appearance-row">
        <span>mode</span>
        <Segmented label="mode" onChange={setPreference} options={modes} value={preference} />
      </div>
      <div className="setting-row appearance-row">
        <span>typeface</span>
        <TypefacePicker />
      </div>
      <div className="setting-row appearance-row">
        <span>palette</span>
        <PalettePicker />
      </div>
      <SettingSwitch
        label="compact list"
        description="Hide thumbnails and reduce the space between saves."
        checked={compact}
        onChange={setCompact}
      />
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
