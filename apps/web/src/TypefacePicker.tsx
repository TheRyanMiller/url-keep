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
