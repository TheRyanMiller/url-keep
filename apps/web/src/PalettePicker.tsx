import { palettes, useTheme } from "./theme";

export function PalettePicker() {
  const { palette, setPalette } = useTheme();
  return (
    <span className="palette-options" role="group" aria-label="palette">
      {palettes.map((name) => (
        <button
          key={name}
          className="palette-option"
          aria-pressed={palette === name}
          data-haptic="selection"
          onClick={() => setPalette(name)}
          type="button"
        >
          <span className="palette-preview" aria-hidden="true">
            <i data-palette={name} />
            <i data-palette={name} />
            <b data-palette={name} />
          </span>
          <span className="palette-caption">{name}</span>
        </button>
      ))}
    </span>
  );
}
