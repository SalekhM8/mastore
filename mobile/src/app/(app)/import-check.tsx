import type { ImportCheckResponse, ImportDecision } from "@contract/app-v1";
import { theOwner } from "@contract/app-v1";
import { Image } from "expo-image";
import { router } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, TextInput, View } from "react-native";
import { useAction } from "../../lib/action";
import { setFlash } from "../../lib/flash";
import { useMe } from "../../lib/session";
import { useScreen } from "../../lib/useScreen";
import { colour, radius, space, TOUCH, type } from "../../theme/tokens";
import { Back } from "../../ui/Back";
import { Button } from "../../ui/Button";
import { IconBox, IconCheck } from "../../ui/icons";
import { KeyboardDone } from "../../ui/KeyboardDone";
import { Card, Notice, Screen, Skeleton } from "../../ui/primitives";
import { Text } from "../../ui/Text";

type Group = ImportCheckResponse["groups"][number];

const WHY: Record<Group["reason"], (strong: boolean) => string> = {
  sku: () => "Same SKU (your own product code)",
  barcode: () => "Same barcode",
  title: (strong) => (strong ? "Almost identical titles" : "Similar titles: check the photos"),
};

function list(words: readonly string[]): string {
  return words.length <= 1 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

/**
 * The import check: the web's /app/catalogue/review. Listings that look like the same item on two
 * marketplaces are shown together; the seller says whether they are, and how many they have.
 */
export default function ImportCheck() {
  const me = useMe();
  const screen = useScreen<ImportCheckResponse>("import-check");
  const action = useAction();
  const [merge, setMerge] = useState<Record<number, boolean>>({});
  const [stock, setStock] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);
  const r = screen.status === "ready" ? screen.data : null;

  // Each group starts as the web's form does: "same item" where the match is strong, the lowest count
  // shown. Only when the groups themselves change: a live reload never undoes what the seller set.
  const shape = r ? JSON.stringify(r.groups.map((g) => g.products.map((p) => p.productId))) : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: `shape` is the groups' identity
  useEffect(() => {
    if (!r) return;
    setMerge(Object.fromEntries(r.groups.map((g, i) => [i, g.reason === "sku" || g.strong])));
    setStock(Object.fromEntries(r.groups.map((g, i) => [i, String(g.suggestedStock)])));
  }, [shape]);

  const confirm = async () => {
    if (!r) return;
    setError(null);
    const decisions: ImportDecision[] = [];
    for (const [i, g] of r.groups.entries()) {
      const same = g.reason === "sku" || (merge[i] ?? false);
      const used = g.products.length === 1 || same;
      const text = (stock[i] ?? "").trim();
      const n = /^\d+$/.test(text) ? Number(text) : null;
      // Every marketplace would be sent this number, so an empty box never means 0.
      if (used && (n === null || n > 100000)) {
        const title = (g.products[0]?.title ?? "").slice(0, 80);
        setError(
          `Enter how many you have${title ? ` for "${title}"` : ""}: a whole number, 0 or more. Nothing was changed.`,
        );
        return;
      }
      decisions.push({ productIds: g.products.map((p) => p.productId), merge: same, stock: n });
    }
    const res = await action.run("import-check", { decisions });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setFlash("products", { kind: "ok", text: res.notice });
    router.back();
  };

  return (
    <Screen
      refreshing={screen.status === "ready" && screen.refreshing}
      onRefresh={screen.status === "ready" ? screen.refresh : undefined}
    >
      <Back label="Back" fallback="/products" />
      {screen.status === "loading" ? <Skeleton height={300} r={radius.card} /> : null}
      {screen.status === "error" ? <Notice kind="error">{screen.error.message}</Notice> : null}
      {r && r.waiting === 0 ? (
        <>
          <Text variant="largeTitle" accessibilityRole="header">
            Imported listings
          </Text>
          {r.connected === 0 ? (
            <Card>
              <Text variant="bodyStrong">No marketplaces connected yet</Text>
              <Text tone="ink2">
                Connect a marketplace and anything already listed there shows up here to check first.
              </Text>
              <Button tone="secondary" label="Go to Marketplaces" onPress={() => router.navigate("/marketplaces")} />
            </Card>
          ) : (
            <Card>
              <IconCheck size={40} color={colour.orange600} />
              <Text variant="bodyStrong">Nothing to check</Text>
              <Text tone="ink2">
                Every imported listing is linked to a product.
                {r.syncOff.length
                  ? ` Sync is off for ${r.syncOff.join(" and ")}, so stock there is not updated. ${me.role === "owner" ? "Turn it on under Marketplaces." : `Ask ${theOwner(me.ownerEmail)} to turn it on.`}`
                  : " When you connect another marketplace, anything already listed there shows up here first."}
              </Text>
            </Card>
          )}
        </>
      ) : null}
      {r && r.waiting > 0 ? (
        <>
          <Text variant="largeTitle" accessibilityRole="header">
            Check your imported listings
          </Text>
          <Text tone="ink2">
            {r.groups.length > 0
              ? `${r.waiting} listing${r.waiting === 1 ? "" : "s"} came in from ${list(r.marketplaces)}. ${r.groups.length} item${r.groups.length === 1 ? " is" : "s are"} on more than one marketplace: check ${r.groups.length === 1 ? "it" : "them"}, then Mastore keeps everything in sync.`
              : `${r.waiting} listing${r.waiting === 1 ? "" : "s"} came in from ${list(r.marketplaces)}, and none of them look like the same item on two marketplaces. Confirm and Mastore keeps them all in sync.`}
          </Text>
          {error ? <Notice kind="error">{error}</Notice> : null}
          {r.groups.map((g, i) => {
            const sku = g.reason === "sku";
            const same = sku || (merge[i] ?? false);
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: groups are positional in this check
              <Card key={i}>
                <Text variant="smallStrong" tone="ink2">
                  {WHY[g.reason](g.strong)}
                </Text>
                {sku ? (
                  <Text tone="ink2">Already one product on these marketplaces. Just confirm how many you have.</Text>
                ) : null}
                {g.products.map((p) => (
                  <View key={p.productId} style={styles.product}>
                    <View style={styles.photo}>
                      {p.photo ? (
                        <Image source={p.photo} style={styles.fill} contentFit="cover" accessibilityLabel={p.title} />
                      ) : (
                        <IconBox size={22} color={colour.ink4} />
                      )}
                    </View>
                    <View style={styles.flex}>
                      <Text variant="bodyStrong">{p.title}</Text>
                      {p.listings.map((l) => (
                        <Text key={`${l.marketplace}-${l.shop}`} variant="small" tone="ink2">
                          {[l.marketplace, l.shop, l.price, l.quantity === null ? null : `shows ${l.quantity}`]
                            .filter(Boolean)
                            .join(" · ")}
                        </Text>
                      ))}
                    </View>
                  </View>
                ))}
                {sku ? null : (
                  <View style={styles.choices} accessibilityRole="radiogroup">
                    {(
                      [
                        [true, "Same item. Keep one stock count across these marketplaces."],
                        [false, "Different items. Keep them apart; Mastore won't suggest this again."],
                      ] as const
                    ).map(([value, label]) => (
                      <Pressable
                        key={String(value)}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: same === value }}
                        onPress={() => setMerge((m) => ({ ...m, [i]: value }))}
                        style={({ pressed }) => [styles.choice, pressed ? styles.pressed : null]}
                      >
                        <View style={[styles.radio, same === value ? styles.radioOn : null]} />
                        <Text style={styles.flex}>{label}</Text>
                      </Pressable>
                    ))}
                  </View>
                )}
                {g.products.length === 1 || same ? (
                  <View style={styles.gap}>
                    <Text variant="smallStrong" tone="ink2">
                      How many do you have?
                    </Text>
                    <TextInput
                      value={stock[i] ?? ""}
                      onChangeText={(t) => setStock((s) => ({ ...s, [i]: t.replace(/[^\d]/g, "").slice(0, 6) }))}
                      keyboardType="number-pad"
                      inputAccessoryViewID="check-done"
                      accessibilityLabel="How many do you have?"
                      style={styles.input}
                    />
                    <Text variant="small" tone="ink2">
                      We've filled in the lowest count these marketplaces show, so nothing oversells. Every marketplace
                      will show this number, less any hold-back (Amazon shows 1 fewer by default).
                    </Text>
                  </View>
                ) : null}
              </Card>
            );
          })}
          <KeyboardDone id="check-done" />
          <Text tone="ink2">
            {r.groups.length > 0 ? "Every other imported listing stays as its own product. " : ""}
            When you confirm, Mastore keeps all {r.waiting} imported listing{r.waiting === 1 ? "" : "s"} in sync: a sale
            anywhere updates stock everywhere.
          </Text>
          <Button label="Confirm and start syncing" busy={action.busy} onPress={() => void confirm()} />
        </>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  fill: { width: "100%", height: "100%" },
  gap: { gap: space.xs },
  product: { flexDirection: "row", gap: space.m },
  photo: {
    width: 56,
    height: 56,
    borderRadius: radius.tag,
    borderWidth: 1,
    borderColor: colour.line,
    backgroundColor: colour.sunk,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  choices: { gap: space.xs },
  choice: { flexDirection: "row", alignItems: "center", gap: space.m, minHeight: TOUCH, paddingVertical: space.xs },
  pressed: { opacity: 0.7 },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: colour.lineStrong },
  radioOn: { borderWidth: 7, borderColor: colour.orange600 },
  input: {
    ...type.body,
    minHeight: TOUCH,
    borderRadius: radius.field,
    borderWidth: 1,
    borderColor: colour.line,
    backgroundColor: colour.surface,
    paddingHorizontal: 14,
    color: colour.ink,
  },
});
