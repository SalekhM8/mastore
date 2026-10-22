import { Redirect } from "expo-router";

/**
 * The marketplace's sign-in hands back to mastore://connected. The sign-in browser normally takes that
 * address itself; if the phone opens the app with it instead, land on Marketplaces, which shows the shop.
 */
export default function Connected() {
  return <Redirect href="/marketplaces" />;
}
