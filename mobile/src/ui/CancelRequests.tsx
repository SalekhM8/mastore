import type { CancelRequest } from "@contract/app-v1";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useAction } from "../lib/action";
import { colour, radius, space } from "../theme/tokens";
import { Button } from "./Button";
import { IconAlert } from "./icons";
import { Notice } from "./primitives";
import { Text } from "./Text";

/**
 * Orders a buyer asked to cancel that the marketplace has not confirmed: don't post them, and where
 * to cancel each. The web's banner, on Home and Orders.
 */
export function CancelRequests({ requests, onChanged }: { requests: CancelRequest[]; onChanged: () => Promise<void> }) {
  const n = requests.length;
  const action = useAction();
  const [message, setMessage] = useState<{ kind: "info" | "error"; text: string } | null>(null);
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
        <View key={`${p.channel}-${p.line}`} style={styles.item}>
          <Text variant="small" tone="ink2">
            {p.channelName} order {p.orderId}
            {p.title ? ` · ${p.title}` : ""}
            {p.channel === "amazon"
              ? ". Cancel it in Amazon Seller Central (Orders > Manage orders > Cancel order)."
              : `. Cancel it on ${p.channelName}.`}
          </Text>
          <Button
            tone="tertiary"
            label="I've dealt with it"
            busy={action.busy}
            onPress={async () => {
              const r = await action.run("cancel-requests/settle", { line: p.line });
              setMessage(r.ok ? { kind: "info", text: r.notice } : { kind: "error", text: r.error });
              if (r.ok) await onChanged();
            }}
          />
        </View>
      ))}
      <Text variant="small" tone="ink2">
        The marketplace does not cancel it for you. Once it confirms the cancellation, Mastore puts the stock back and
        this goes away. If the marketplace turned the request down, or you've handled it another way, tap I've dealt
        with it.
      </Text>
      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  warn: { backgroundColor: colour.warnTint, borderRadius: radius.field, padding: space.l, gap: space.s },
  message: { flexDirection: "row", gap: space.s, alignItems: "flex-start" },
  item: { gap: space.xs },
  flex: { flex: 1 },
});
