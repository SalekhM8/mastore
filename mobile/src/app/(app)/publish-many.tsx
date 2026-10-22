import type { PublishManyResponse } from "@contract/app-v1";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useAction } from "../../lib/action";
import { useScreen } from "../../lib/useScreen";
import { colour, radius, space, TOUCH } from "../../theme/tokens";
import { Back } from "../../ui/Back";
import { Button } from "../../ui/Button";
import { IconCheck } from "../../ui/icons";
import { Card, Notice, Screen, Skeleton } from "../../ui/primitives";
import { Text } from "../../ui/Text";

const key = (productId: string, accountId: string) => `${productId}:${accountId}`;

/**
 * Publish many, as the web's /app/catalogue/publish: each chosen product against each shop, ready ones
 * ticked. What is not ready says why; it is fixed on that product's Sell on.
 */
export default function PublishMany() {
  const { ids } = useLocalSearchParams<{ ids: string }>();
  const list = (ids ?? "").split(",").filter(Boolean).slice(0, 100);
  const screen = useScreen<PublishManyResponse>(`publish-many?${list.map((x) => `ids=${x}`).join("&")}`);
  const action = useAction();
  const [ticked, setTicked] = useState<Set<string> | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  useEffect(() => {
    if (ticked === null && screen.status === "ready") {
      const all = new Set<string>();
      for (const p of screen.data.products) for (const c of p.cells) if (c.canPublish) all.add(key(p.id, c.accountId));
      setTicked(all);
    }
  }, [screen, ticked]);

  const data = screen.status === "ready" ? screen.data : null;
  const name = (accountId: string) => data?.accounts.find((a) => a.id === accountId);
  // Only pairs that can still be published count.
  const publishable = new Set(
    (data?.products ?? []).flatMap((p) => p.cells.filter((c) => c.canPublish).map((c) => key(p.id, c.accountId))),
  );
  const count = [...(ticked ?? [])].filter((k) => publishable.has(k)).length;

  return (
    <Screen
      refreshing={screen.status === "ready" && screen.refreshing}
      onRefresh={screen.status === "ready" ? screen.refresh : undefined}
    >
      <Back label="Products" fallback="/products" />
      <Text variant="largeTitle" accessibilityRole="header">
        Publish many
      </Text>
      <Text tone="ink2">
        Ready marketplaces are ticked. Anything that needs a detail says what; open the product's Sell on to add it.
      </Text>
      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
      {screen.status === "loading" ? (
        <View style={styles.gap} accessible accessibilityLabel="Checking what each marketplace needs">
          <Skeleton height={140} r={radius.card} />
          <Skeleton height={140} r={radius.card} />
          <Text variant="small" tone="ink3">
            Checking what each marketplace needs…
          </Text>
        </View>
      ) : null}
      {screen.status === "error" ? <Notice kind="error">{screen.error.message}</Notice> : null}
      {data && data.accounts.length === 0 ? (
        <Card>
          <Text>No marketplaces are connected yet, so there is nowhere to publish to.</Text>
        </Card>
      ) : null}
      {data?.products.map((p) => (
        <Card key={p.id}>
          <Pressable accessibilityRole="link" onPress={() => router.push(`/product/${p.id}`)}>
            <Text variant="bodyStrong">{p.title}</Text>
          </Pressable>
          {p.cells.map((c) => {
            const k = key(p.id, c.accountId);
            const on = !!ticked?.has(k);
            const a = name(c.accountId);
            return (
              <Pressable
                key={k}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: c.canPublish && on, disabled: !c.canPublish }}
                accessibilityLabel={`${a?.label ?? ""}: ${c.text}`}
                disabled={!c.canPublish}
                onPress={() =>
                  setTicked((t) => {
                    const n = new Set(t ?? []);
                    if (on) n.delete(k);
                    else n.add(k);
                    return n;
                  })
                }
                style={styles.cell}
              >
                {c.canPublish ? (
                  <View style={[styles.box, on ? styles.boxOn : null]}>
                    {on ? <IconCheck size={16} color={colour.white} /> : null}
                  </View>
                ) : (
                  <View style={styles.boxSpace} />
                )}
                <View style={styles.flex}>
                  <Text variant="smallStrong">{a?.label}</Text>
                  <Text variant="small" tone={c.canPublish ? "ink2" : c.text.startsWith("Failed") ? "badInk" : "ink2"}>
                    {c.text}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </Card>
      ))}
      {data?.accounts.length ? (
        <Button
          label={count ? `Publish ${count} listing${count === 1 ? "" : "s"}` : "Nothing ticked"}
          disabled={count === 0}
          busy={action.busy}
          onPress={async () => {
            setMessage(null);
            const pairs = [...(ticked ?? [])]
              .filter((k) => publishable.has(k))
              .map((k) => {
                const [productId, accountId] = k.split(":");
                return { productId, accountId };
              });
            const r = await action.run("publish-many", { pairs });
            setMessage(r.ok ? { kind: "ok", text: r.notice } : { kind: "error", text: r.error });
            if (r.ok) {
              // Re-tick from the fresh plan, once it is back: what was just sent is publishing now.
              await screen.reload();
              setTicked(null);
            }
          }}
        />
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  gap: { gap: space.m },
  flex: { flex: 1 },
  cell: { flexDirection: "row", alignItems: "center", gap: space.m, minHeight: TOUCH },
  box: {
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: colour.lineStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  boxOn: { backgroundColor: colour.orange600, borderColor: colour.orange600 },
  boxSpace: { width: 24 },
});
