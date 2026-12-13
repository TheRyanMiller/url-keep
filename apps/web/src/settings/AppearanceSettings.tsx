import { Check } from "lucide-react";
import { useState } from "react";
import { hapticsEnabled, hapticsSupport, setHapticsEnabled, switchHaptic } from "../haptics";
import { styles, useTheme, type Style, type ThemePreference } from "../theme";
import { TypefacePicker } from "../TypefacePicker";
import { Segmented } from "../ui";
import { Section, SettingSwitch } from "./controls";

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
      <div className="style-options" role="group" aria-label="style">
        {(Object.keys(styles) as Style[]).map((name) => (
          <button
            aria-pressed={style === name}
            className="style-option"
            data-haptic="selection"
            key={name}
            onClick={() => setStyle(name)}
            type="button"
          >
            <span
              aria-hidden="true"
              className="style-preview"
              data-style={name}
              data-typeface={styles[name]}
            >
              Aa<span className="sample-lines" />
            </span>
            <span className="style-caption">
              {name}
              {style === name && <Check aria-hidden="true" size={15} strokeWidth={2.3} />}
            </span>
          </button>
        ))}
      </div>
      <div className="setting-row appearance-row">
        <span>color scheme</span>
        <Segmented label="color scheme" onChange={setPreference} options={modes} value={preference} />
      </div>
      <div className="setting-row appearance-row">
        <span>typeface</span>
        <TypefacePicker />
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
