import type { ProductRow } from "@contract/app-v1";
import { Image } from "expo-image";
import { router } from "expo-router";
import { useRef } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Swipeable, { type SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import { pounds } from "../lib/format";
import { colour, radius, space } from "../theme/tokens";
import { Badge, ChannelSquare } from "./Badge";
import { IconBox, IconCheck } from "./icons";
import { Text } from "./Text";

/** Only one row is swiped open at a time. */
let openRow: SwipeableMethods | null = null;

/**
 * One product on the list, as the web's table row: photo, title, SKU, stock, price, marketplaces and
 * the stock pill. Swipe left for Set stock and End on (docs/mobile-app.md); screen readers get the
 * same two as actions on the row.
 */
export function ProductListRow({
  p,
  selecting = false,
  selected = false,
  onToggle,
}: {
  p: ProductRow;
  /** Choosing products for Publish many: a tap ticks the row, and there is no swipe. */
  selecting?: boolean;
  selected?: boolean;
  onToggle?: () => void;
}) {
  const swipe = useRef<SwipeableMethods>(null);
  const endable = p.listings.filter((l) => l.canEnd);
  const open = (path: string) => {
    swipe.current?.close();
    router.push(path as never);
  };
  const setStock = () => open(`/stock/${p.id}`);
  const end = () => open(`/end/${p.id}`);
  const marketplaces = p.listings.length
    ? p.listings.map((l) => `${l.channelName}: ${l.words}`).join(". ")
    : "Not on any marketplace yet";

  return (
    <Swipeable
      enabled={!selecting}
      // FlashList reuses row views as it scrolls: a new product gets a new swipe, never one left open.
      key={p.id}
      ref={swipe}
      friction={2}
      rightThreshold={40}
      overshootRight={false}
      onSwipeableWillOpen={() => {
        if (openRow && openRow !== swipe.current) openRow.close();
        openRow = swipe.current;
      }}
      onSwipeableClose={() => {
        if (openRow === swipe.current) openRow = null;
      }}
      renderRightActions={() => (
        <View style={styles.actions}>
          <SwipeAction label="Set stock" onPress={setStock} tone="neutral" />
          {endable.length ? <SwipeAction label="End on…" onPress={end} tone="bad" /> : null}
        </View>
      )}
    >
      <Pressable
        accessibilityRole={selecting ? "checkbox" : "button"}
        accessibilityState={selecting ? { checked: selected } : undefined}
        accessibilityLabel={`${p.title}. ${p.onHand} in stock, ${p.stock.label}. ${pounds(p.priceMinor)}. ${marketplaces}.`}
        accessibilityHint={selecting ? undefined : "Opens the product"}
        accessibilityActions={
          selecting
            ? []
            : [
                { name: "setStock", label: "Set stock" },
                ...(endable.length ? [{ name: "end", label: "End on a marketplace" }] : []),
              ]
        }
        onAccessibilityAction={(e) => (e.nativeEvent.actionName === "setStock" ? setStock() : end())}
        onPress={() => (selecting ? onToggle?.() : router.push(`/product/${p.id}`))}
        style={({ pressed }) => [styles.row, pressed ? styles.pressed : null]}
      >
        {selecting ? (
          <View style={[styles.box, selected ? styles.boxOn : null]}>
            {selected ? <IconCheck size={16} color={colour.white} /> : null}
          </View>
        ) : null}
        <View style={styles.photo}>
          {p.photo ? (
            <Image source={p.photo} style={styles.img} contentFit="cover" recyclingKey={p.id} transition={120} />
          ) : (
            <IconBox size={22} color={colour.ink4} />
          )}
        </View>
        <View style={styles.main}>
          <Text variant="bodyStrong" numberOfLines={2}>
            {p.title}
          </Text>
          <Text variant="small" tone="ink2" numberOfLines={1}>
            {[p.sku, pounds(p.priceMinor)].filter(Boolean).join(" · ")}
          </Text>
          <View style={styles.meta}>
            <Badge label={`${p.onHand} · ${p.stock.label}`} tone={p.stock.tone} />
            {p.listings.length === 0 ? (
              <Text variant="small" tone="ink3">
                None yet
              </Text>
            ) : (
              <View style={styles.channels}>
                {p.listings.map((l) => (
                  <ChannelSquare key={l.id} channel={l.channel} dot={l.dot} />
                ))}
              </View>
            )}
          </View>
        </View>
      </Pressable>
    </Swipeable>
  );
}

function SwipeAction({ label, onPress, tone }: { label: string; onPress: () => void; tone: "neutral" | "bad" }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        styles.action,
        { backgroundColor: tone === "bad" ? colour.badTint : colour.orange100 },
        pressed ? styles.pressed : null,
      ]}
    >
      <Text variant="smallStrong" tone={tone === "bad" ? "badInk" : "ink"}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    gap: space.m,
    paddingVertical: space.m,
    paddingHorizontal: space.xl,
    backgroundColor: colour.page,
  },
  pressed: { opacity: 0.85 },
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
  img: { width: "100%", height: "100%" },
  main: { flex: 1, gap: 4 },
  meta: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.s, marginTop: 2 },
  channels: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  actions: { flexDirection: "row" },
  box: {
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: colour.lineStrong,
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "center",
  },
  boxOn: { backgroundColor: colour.orange600, borderColor: colour.orange600 },
  action: { width: 92, alignItems: "center", justifyContent: "center", paddingHorizontal: space.s },
});
