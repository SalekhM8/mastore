import type { ReturnItem, ReturnsResponse } from "@contract/app-v1";
import { router } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useAction } from "../../lib/action";
import { useScreen } from "../../lib/useScreen";
import { colour, space } from "../../theme/tokens";
import { Back } from "../../ui/Back";
import { Button } from "../../ui/Button";
import { Card, Notice, Screen, Skeleton } from "../../ui/primitives";
import { Text } from "../../ui/Text";

/** Returns: the web's /app/returns. A returned item goes back on sale only when the seller says so. */
export default function Returns() {
  const screen = useScreen<ReturnsResponse>("returns");
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  return (
    <Screen
      refreshing={screen.status === "ready" && screen.refreshing}
      onRefresh={
        screen.status === "ready"
          ? () => {
              setMessage(null);
              void screen.refresh();
            }
          : undefined
      }
    >
      <Back label="Back" fallback="/orders" />
      <Text variant="largeTitle" accessibilityRole="header">
        Returns
      </Text>
      <Text tone="ink2">
        A returned item only goes back on sale when you say so, in case it came back damaged. Cancellations before
        dispatch restock on their own.
      </Text>
      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
      {screen.status === "loading" ? <Skeleton height={140} /> : null}
      {screen.status === "error" ? (
        <>
          <Notice kind="error">{screen.error.message}</Notice>
          <Button label="Try again" onPress={() => void screen.refresh()} />
        </>
      ) : null}
      {screen.status === "ready" ? (
        <>
          {screen.error ? (
            <Notice kind={screen.error.code === "offline" ? "info" : "error"}>{screen.error.message}</Notice>
          ) : null}
          {screen.data.pending.length === 0 ? (
            <Card>
              <Text tone="ink2">No returns waiting for you.</Text>
            </Card>
          ) : (
            screen.data.pending.map((r) => (
              <Pending
                key={r.id}
                r={r}
                onDone={async (m) => {
                  setMessage(m);
                  await screen.reload();
                }}
              />
            ))
          )}
          {screen.data.decided.length ? (
            <>
              <Text variant="title" accessibilityRole="header" style={styles.top}>
                Decided
              </Text>
              <Card style={styles.list}>
                {screen.data.decided.map((r, i) => (
                  <View key={r.id} style={[styles.row, i > 0 ? styles.divider : null]}>
                    <Text variant="bodyStrong">{r.title}</Text>
                    <Text variant="small" tone="ink2">
                      {r.line}
                    </Text>
                    <Text variant="small" tone="ink2">
                      {r.outcome}
                    </Text>
                  </View>
                ))}
              </Card>
            </>
          ) : null}
        </>
      ) : null}
    </Screen>
  );
}

function Pending({
  r,
  onDone,
}: {
  r: ReturnItem;
  onDone: (m: { kind: "ok" | "error"; text: string }) => Promise<void>;
}) {
  const action = useAction();
  const [which, setWhich] = useState<boolean | null>(null);
  const decide = async (restock: boolean) => {
    setWhich(restock);
    const res = await action.run(`returns/${r.id}`, { restock });
    // Stays busy until the list has reloaded, so a second tap can't decide it again.
    await onDone(res.ok ? { kind: "ok", text: `${r.title}: ${res.notice}` } : { kind: "error", text: res.error });
    setWhich(null);
  };
  return (
    <Card>
      <Text variant="bodyStrong">{r.title}</Text>
      <Text variant="small" tone="ink2">
        {r.line}
      </Text>
      {r.removed ? (
        <>
          <Text variant="small" tone="ink2">
            You removed this product, so it can't go back on sale. Restore it first, or choose Don't restock.
          </Text>
          <Button tone="secondary" label="Removed products" onPress={() => router.push("/removed")} />
        </>
      ) : (
        <Button
          label="Put back on sale"
          busy={which === true}
          disabled={which !== null}
          onPress={() => void decide(true)}
        />
      )}
      <Button
        tone="tertiary"
        label="Don't restock"
        busy={which === false}
        disabled={which !== null}
        onPress={() => void decide(false)}
      />
    </Card>
  );
}

const styles = StyleSheet.create({
  top: { marginTop: space.s },
  list: { paddingVertical: 0, gap: 0 },
  row: { paddingVertical: space.m, gap: 2 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth * 2, borderTopColor: colour.line },
});
