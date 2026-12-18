import { palettes, useTheme } from "./theme";
import { selectWithArrows } from "./ui";

export function PalettePicker() {
  const { palette, setPalette } = useTheme();
  return (
    <span className="palette-options" role="group" aria-label="palette" onKeyDown={selectWithArrows}>
      {palettes.map((name) => (
        <button
          key={name}
          className="palette-option"
          aria-pressed={palette === name}
          data-haptic="selection"
          onClick={() => setPalette(name)}
          type="button"
        >
          <span className="palette-preview" data-palette={name} aria-hidden="true">Aa</span>
          <span className="palette-caption">{name}</span>
        </button>
      ))}
    </span>
  );
}
