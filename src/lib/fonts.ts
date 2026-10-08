import { Plus_Jakarta_Sans } from "next/font/google";

/**
 * Plus Jakarta Sans: the closest open match to the style guide's face (wide geometric letters, two-storey a,
 * geometric bold italic for emphasis). See docs/design/mastore-design-system.md.
 */
export const jakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  weight: "variable",
  style: ["normal", "italic"],
  variable: "--font-jakarta",
  display: "swap",
});
