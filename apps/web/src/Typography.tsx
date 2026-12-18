import { styles, useTheme } from "./theme";
import { Segmented } from "./ui";

const options = Object.values(styles).map((value) => ({
  value,
  label: <span data-typeface={value}>{value}</span>,
}));

export function TypefacePicker() {
  const { typeface, setTypeface } = useTheme();
  return <Segmented label="typeface" onChange={setTypeface} options={options} value={typeface} />;
}

const sizes = (["s", "m", "l"] as const).map((value, index) => ({
  value,
  name: ["Small", "Medium", "Large"][index] + " text size",
  label: <span className={`size-sample size-${value}`}>A</span>,
}));

export function TextSizePicker() {
  const { textSize, setTextSize } = useTheme();
  return <Segmented label="Text size" onChange={setTextSize} options={sizes} value={textSize} />;
}

const spacings = (["tight", "normal", "loose"] as const).map((value, index) => {
  const gap = 4 + index * 2;
  return {
    value,
    name: value + " line spacing",
    label: (
      <>
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <path d={`M2 ${10 - gap}h16 M2 10h16 M2 ${10 + gap}h11`} />
        </svg>
        <span className="spacing-label">{value}</span>
      </>
    ),
  };
});

export function LineSpacingPicker() {
  const { spacing, setSpacing } = useTheme();
  return <Segmented label="Line spacing" onChange={setSpacing} options={spacings} value={spacing} />;
}
