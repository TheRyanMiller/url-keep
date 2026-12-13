import { useTheme, type Typeface } from "./theme";
import { Segmented } from "./ui";

const faces: Typeface[] = ["mono", "serif", "sans"];
// "style default" is no choice of face: it follows the style.
const options = [
  { value: "default" as const, label: "style default" },
  ...faces.map((value) => ({ value, label: <span data-typeface={value}>{value}</span> })),
];

export function TypefacePicker() {
  const { typeface, setTypeface } = useTheme();
  return (
    <Segmented
      label="typeface"
      onChange={(value) => setTypeface(value === "default" ? null : value)}
      options={options}
      value={typeface ?? "default"}
    />
  );
}
