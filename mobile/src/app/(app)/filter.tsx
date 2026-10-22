import type { ProductsResponse } from "@contract/app-v1";
import { router } from "expo-router";
import { Pressable, StyleSheet, View } from "react-native";
import { type ProductFilters, STOCK_LABEL, setProductFilters, useProductFilters } from "../../lib/productFilters";
import { useScreen } from "../../lib/useScreen";
import { colour, radius, space, TOUCH } from "../../theme/tokens";
import { Button } from "../../ui/Button";
import { IconCheck } from "../../ui/icons";
import { Notice, Skeleton } from "../../ui/primitives";
import { Sheet } from "../../ui/Sheet";
import { Text } from "../../ui/Text";

/** The web's Stock and Marketplace filters, as a sheet. Choosing one applies it straight away. */
export default function Filter() {
  const f = useProductFilters();
  // Only the marketplace names are needed: one product is enough to get them.
  const screen = useScreen<ProductsResponse>("products?limit=1");
  const set = (next: Partial<ProductFilters>) => setProductFilters({ ...f, ...next });

  return (
    <Sheet title="Filter" scroll>
      <Group label="Stock">
        <Choice label="Any" on={f.stock === null} onPress={() => set({ stock: null })} />
        {(["in", "low", "out"] as const).map((s) => (
          <Choice key={s} label={STOCK_LABEL[s]} on={f.stock === s} onPress={() => set({ stock: s })} />
        ))}
      </Group>
      {screen.status === "loading" ? <Skeleton height={TOUCH * 2} /> : null}
      {screen.status === "error" ? <Notice kind="error">{screen.error.message}</Notice> : null}
      {screen.status === "ready" && screen.data.accounts.length ? (
        <Group label="Marketplace">
          <Choice label="Any" on={f.market === null} onPress={() => set({ market: null })} />
          {screen.data.accounts.map((a) => (
            <View key={a.id} style={styles.account}>
              <Choice
                label={`Listed on ${a.channelName}`}
                hint={a.name}
                on={f.market === `on:${a.id}`}
                onPress={() => set({ market: `on:${a.id}` })}
              />
              <Choice
                label={`Not listed on ${a.channelName}`}
                hint={a.name}
                on={f.market === `off:${a.id}`}
                onPress={() => set({ market: `off:${a.id}` })}
              />
            </View>
          ))}
        </Group>
      ) : null}
      <Button label="Show products" onPress={() => router.back()} />
    </Sheet>
  );
}

function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View style={styles.group} accessibilityRole="radiogroup" accessibilityLabel={label}>
      <Text variant="smallStrong" tone="ink2">
        {label}
      </Text>
      <View style={styles.list}>{children}</View>
    </View>
  );
}

function Choice({ label, hint, on, onPress }: { label: string; hint?: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: on }}
      accessibilityLabel={hint ? `${label}, ${hint}` : label}
      onPress={onPress}
      style={({ pressed }) => [styles.choice, pressed ? styles.pressed : null]}
    >
      <View style={styles.flex}>
        <Text variant={on ? "bodyStrong" : "body"}>{label}</Text>
        {hint ? (
          <Text variant="small" tone="ink3">
            {hint}
          </Text>
        ) : null}
      </View>
      {on ? <IconCheck size={20} color={colour.orange600} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  group: { gap: space.s },
  list: {
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colour.line,
    backgroundColor: colour.surface,
    overflow: "hidden",
  },
  account: { borderTopWidth: 1, borderTopColor: colour.line },
  choice: {
    minHeight: TOUCH,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: space.l,
    paddingVertical: 10,
    gap: space.s,
  },
  pressed: { backgroundColor: colour.sunk },
  flex: { flex: 1 },
});
