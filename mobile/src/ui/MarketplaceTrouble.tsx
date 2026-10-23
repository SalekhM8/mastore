import type { MarketplaceTrouble as Trouble } from "@contract/app-v1";
import { router } from "expo-router";
import { StyleSheet, View } from "react-native";
import { colour, radius, space } from "../theme/tokens";
import { Button } from "./Button";
import { IconAlert } from "./icons";
import { Text } from "./Text";

/**
 * A marketplace that is connected but failing a check, shown on Home and Updates as the web's
 * Dashboard banner. Clears by itself once a check passes.
 */
export function MarketplaceTrouble({ trouble }: { trouble: Trouble[] }) {
  return (
    <View style={styles.warn} accessibilityRole="summary">
      <View style={styles.message}>
        <IconAlert size={20} color={colour.warnInk} />
        <Text variant="bodyStrong" style={styles.flex}>
          {trouble.map((t) => t.channelName).join(" and ")} {trouble.length === 1 ? "is" : "are"} having trouble
        </Text>
      </View>
      {trouble.flatMap((t) =>
        t.lines.map((l) => (
          <Text key={`${t.accountId}-${l}`} variant="small" tone="ink2">
            {t.channelName}: {l}
          </Text>
        )),
      )}
      <Text variant="small" tone="ink2">
        Mastore checks again every 3 hours and this goes once the check passes.
      </Text>
      <Button tone="tertiary" label="Check it now on Marketplaces" onPress={() => router.navigate("/marketplaces")} />
    </View>
  );
}

const styles = StyleSheet.create({
  warn: { backgroundColor: colour.warnTint, borderRadius: radius.field, padding: space.l, gap: space.s },
  message: { flexDirection: "row", gap: space.s, alignItems: "flex-start" },
  flex: { flex: 1 },
});
