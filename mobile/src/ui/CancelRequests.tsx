import type { CancelRequest } from "@contract/app-v1";
import { StyleSheet, View } from "react-native";
import { colour, radius, space } from "../theme/tokens";
import { IconAlert } from "./icons";
import { Text } from "./Text";

/**
 * Orders a buyer asked to cancel that the marketplace has not confirmed: don't post them, and where
 * to cancel each. The web's banner, on Home and Orders.
 */
export function CancelRequests({ requests }: { requests: CancelRequest[] }) {
  const n = requests.length;
  return (
    <View style={styles.warn} accessibilityRole="alert">
      <View style={styles.message}>
        <IconAlert size={20} color={colour.warnInk} />
        <Text variant="bodyStrong" style={styles.flex}>
          Don't post {n === 1 ? "this order" : `these ${n} orders`}: the buyer asked to cancel, and you need to cancel{" "}
          {n === 1 ? "it" : "them"}
        </Text>
      </View>
      {requests.map((p) => (
        <Text key={`${p.channel}-${p.orderId}`} variant="small" tone="ink2">
          {p.channelName} order {p.orderId}
          {p.title ? ` · ${p.title}` : ""}
          {p.channel === "amazon"
            ? ". Cancel it in Amazon Seller Central (Orders > Manage orders > Cancel order)."
            : `. Cancel it on ${p.channelName}.`}
        </Text>
      ))}
      <Text variant="small" tone="ink2">
        The marketplace does not cancel it for you. Once it confirms the cancellation, Mastore puts the stock back and
        this goes away.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  warn: { backgroundColor: colour.warnTint, borderRadius: radius.field, padding: space.l, gap: space.s },
  message: { flexDirection: "row", gap: space.s, alignItems: "flex-start" },
  flex: { flex: 1 },
});
