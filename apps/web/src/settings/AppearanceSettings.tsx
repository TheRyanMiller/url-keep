import { Monitor, Moon, Sun } from "lucide-react";
import { useState } from "react";
import { hapticsEnabled, hapticsSupport, setHapticsEnabled, switchHaptic } from "../haptics";
import { PalettePicker } from "../PalettePicker";
import { styles, useTheme, type Style, type ThemePreference } from "../theme";
import { LineSpacingPicker, TextSizePicker, TypefacePicker } from "../Typography";
import { Segmented } from "../ui";
import { Section, SettingSwitch } from "./controls";

const styleOptions = (Object.keys(styles) as Style[]).map((value) => ({
  value,
  label: <span data-typeface={styles[value]}>{value}</span>,
}));
const modeIcons = { system: Monitor, light: Sun, dark: Moon };
const modes = (Object.keys(modeIcons) as ThemePreference[]).map((value) => {
  const Icon = modeIcons[value];
  return { value, label: <><Icon size={16} aria-hidden="true" /><span>{value}</span></> };
});

export function AppearanceSettings() {
  const { preference, setPreference, style, setStyle, compact, setCompact,
    typeface, textSize, spacing, resetTypography } = useTheme();
  const [haptics, setHaptics] = useState(hapticsEnabled);

  return (
    <Section title="appearance">
      <div className="setting-row appearance-row">
        <span>Style</span>
        <Segmented label="style" onChange={setStyle} options={styleOptions} value={style} />
      </div>
      <div className="setting-row appearance-row">
        <span>Mode</span>
        <Segmented label="mode" onChange={setPreference} options={modes} value={preference} />
      </div>
      <div className="setting-row appearance-row">
        <span>Palette</span>
        <PalettePicker />
      </div>
      <div className="setting-row appearance-row">
        <span>Typeface</span>
        <TypefacePicker />
      </div>
      <div className="setting-row appearance-row">
        <span>Text size</span>
        <TextSizePicker />
      </div>
      <div className="setting-row appearance-row">
        <span>Line spacing</span>
        <LineSpacingPicker />
      </div>
      {(typeface !== styles[style] || textSize !== "m" || spacing !== "normal") && (
        <button type="button" className="setting-row" data-haptic="selection" onClick={resetTypography}>
          Reset typography
        </button>
      )}
      <SettingSwitch
        label="Compact list"
        description="Hide thumbnails and reduce the space between saves."
        checked={compact}
        onChange={setCompact}
      />
      {hapticsSupport() ? (
        <SettingSwitch
          checked={haptics}
          label="Haptic feedback"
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
