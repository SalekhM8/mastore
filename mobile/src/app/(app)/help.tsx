import { useState } from "react";
import { Linking } from "react-native";
import { useMe } from "../../lib/session";
import { Back } from "../../ui/Back";
import { Button } from "../../ui/Button";
import { Card, Notice, Screen } from "../../ui/primitives";
import { Text } from "../../ui/Text";

const HOW: { q: string; a: string; owner?: boolean; feature?: "team" }[] = [
  {
    q: "Connect a marketplace",
    a: "Marketplaces › Connect. You sign in to the marketplace itself; Mastore imports what you already sell there and asks you to check any item it finds on two marketplaces before it keeps them in sync.",
    owner: true,
  },
  {
    q: "Add a product",
    a: "Products › Add new, or Scan its barcode. A book's ISBN fills in its title when Amazon is connected.",
  },
  {
    q: "Sell it on your marketplaces",
    a: "Open the product › Choose where to sell. Mastore picks each marketplace's category and fills its details from the product. Fix anything flagged, then publish once.",
  },
  {
    q: "Change stock",
    a: "Open the product, set the number, then Update stock everywhere. Every live listing follows. Amazon is shown 1 fewer by default, so the last unit can't sell twice; change that under the shop's settings.",
  },
  {
    q: "A buyer asks to cancel",
    a: "A banner on Home and Orders says which order and where to cancel it. The marketplace doesn't cancel it for you. Once it confirms, Mastore puts the stock back.",
  },
  {
    q: "A return comes back",
    a: "Orders › Returns. Put it back on sale, or don't restock it if it came back damaged.",
  },
  {
    q: "An update stopped",
    a: "Orders › Updates › Needs attention. Fix what the marketplace said on the product, then Retry.",
  },
  {
    q: "Add someone to your team",
    a: "More › Team › Invite by email. They get their own login and see the same products, stock and orders.",
    owner: true,
    feature: "team",
  },
];

/** Help: how to do the main things, and how to reach us. Nothing about prices or plans. */
export default function Help() {
  const me = useMe();
  const [noMail, setNoMail] = useState(false);
  return (
    <Screen>
      <Back label="More" fallback="/more" />
      <Text variant="largeTitle" accessibilityRole="header">
        Help
      </Text>
      {HOW.filter((h) => (!h.owner || me.role === "owner") && (!h.feature || me.features.includes(h.feature))).map(
        (h) => (
          <Card key={h.q}>
            <Text variant="bodyStrong" accessibilityRole="header">
              {h.q}
            </Text>
            <Text tone="ink2">{h.a}</Text>
          </Card>
        ),
      )}
      <Card>
        <Text variant="bodyStrong">Talk to us</Text>
        <Text tone="ink2">Questions, problems or ideas: email us.</Text>
        <Button
          tone="secondary"
          label="Email hello@mastorehq.com"
          onPress={() =>
            // A phone with no mail app set up refuses mailto: the address below is there to copy instead.
            void Linking.openURL("mailto:hello@mastorehq.com").catch(() => setNoMail(true))
          }
        />
        {noMail ? (
          <Notice>This phone has no mail app set up. Copy the address below into the one you use.</Notice>
        ) : null}
        <Text selectable variant="bodyStrong">
          hello@mastorehq.com
        </Text>
      </Card>
      <Button
        tone="plain"
        label="Privacy policy"
        onPress={() => void Linking.openURL("https://mastorehq.com/privacy?app=1")}
      />
    </Screen>
  );
}
