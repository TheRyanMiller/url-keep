import { useTheme, type Typeface } from "./theme";
import { Segmented } from "./ui";

const faces: Typeface[] = ["mono", "serif", "sans"];
const options = faces.map((value) => ({
  value,
  label: <span data-typeface={value}>{value}</span>,
}));

export function TypefacePicker() {
  const { typeface, setTypeface } = useTheme();
  return <Segmented label="typeface" onChange={setTypeface} options={options} value={typeface} />;
}
