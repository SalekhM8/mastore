import type { RemovedResponse } from "@contract/app-v1";
import { router } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useAction } from "../../lib/action";
import { setFlash } from "../../lib/flash";
import { useScreen } from "../../lib/useScreen";
import { colour, space } from "../../theme/tokens";
import { Back } from "../../ui/Back";
import { Button } from "../../ui/Button";
import { IconTrash } from "../../ui/icons";
import { Card, Notice, Screen, Skeleton } from "../../ui/primitives";
import { Text } from "../../ui/Text";

/** Products removed in the last 30 days, with Restore (the web's Products › Removed). */
export default function Removed() {
  const screen = useScreen<RemovedResponse>("products/removed");
  return (
    <Screen
      refreshing={screen.status === "ready" && screen.refreshing}
      onRefresh={screen.status === "ready" ? screen.refresh : undefined}
    >
      <View>
        <Back label="Products" fallback="/products" />
        <Text variant="largeTitle" accessibilityRole="header">
          Removed
        </Text>
      </View>
      <Text tone="ink2">
        Products you removed in the last 30 days. Restoring one brings it back to your products with its stock history.
        It is not listed anywhere until you publish it again.
      </Text>
      {screen.status === "loading" ? (
        <>
          <Skeleton height={88} />
          <Skeleton height={88} />
        </>
      ) : null}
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
          {screen.data.items.length === 0 ? (
            <Card style={styles.empty}>
              <IconTrash size={40} color={colour.orange600} />
              <Text variant="bodyStrong">Nothing removed</Text>
              <Text tone="ink2" style={styles.center}>
                Products you remove show here for 30 days, so you can bring them back.
              </Text>
            </Card>
          ) : (
            screen.data.items.map((p) => <RemovedRow key={p.id} p={p} />)
          )}
        </>
      ) : null}
    </Screen>
  );
}

function RemovedRow({ p }: { p: RemovedResponse["items"][number] }) {
  const action = useAction();
  const [error, setError] = useState<string | null>(null);
  return (
    <Card>
      <View style={styles.rowText}>
        <Text variant="bodyStrong">{p.title}</Text>
        <Text variant="small" tone="ink2">
          {[p.sku, `Removed ${p.removed}`].filter(Boolean).join(" · ")}
        </Text>
      </View>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <Button
        tone="secondary"
        label="Restore"
        busy={action.busy}
        onPress={async () => {
          setError(null);
          const r = await action.run(`products/${p.id}/restore`);
          if (!r.ok) {
            setError(r.error);
            return;
          }
          // As the web: restoring opens the product, with what to do next.
          setFlash(`product:${p.id}`, { kind: "ok", text: r.notice });
          router.replace(`/product/${p.id}`);
        }}
      />
    </Card>
  );
}

const styles = StyleSheet.create({
  empty: { alignItems: "center", paddingVertical: space.xxl },
  center: { textAlign: "center" },
  rowText: { gap: 2 },
});
