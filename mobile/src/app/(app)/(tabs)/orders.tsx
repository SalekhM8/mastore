import type { OrdersResponse } from "@contract/app-v1";
import { router } from "expo-router";
import { useState } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { useScreen } from "../../../lib/useScreen";
import { colour, radius, shadow, space, TOUCH } from "../../../theme/tokens";
import { ChannelChip } from "../../../ui/Badge";
import { Button } from "../../../ui/Button";
import { CancelRequests } from "../../../ui/CancelRequests";
import { IconAlert, IconChevron, IconReturn, IconSync } from "../../../ui/icons";
import { Card, Notice, Screen, Skeleton } from "../../../ui/primitives";
import { Text } from "../../../ui/Text";

type Sales = NonNullable<OrdersResponse["sales"]>;
const PERIODS = [7, 30, 90] as const;

/**
 * Orders: buyers' cancel requests, the way into Updates and Returns, and the web's Sales figures
 * where the workspace has them. Where it doesn't, the tab simply has no figures: nothing says why.
 */
export default function Orders() {
  const [days, setDays] = useState<(typeof PERIODS)[number]>(30);
  const screen = useScreen<OrdersResponse>(`orders?days=${days}`);
  return (
    <Screen
      tabBar
      refreshing={screen.status === "ready" && screen.refreshing}
      onRefresh={screen.status === "ready" ? screen.refresh : undefined}
    >
      <Text variant="largeTitle" accessibilityRole="header">
        Orders
      </Text>
      {screen.status === "loading" ? (
        <>
          <Skeleton height={TOUCH * 2} r={radius.card} />
          <Skeleton height={220} r={radius.card} />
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
          {screen.data.cancelRequests.length ? (
            <CancelRequests requests={screen.data.cancelRequests} onChanged={screen.reload} />
          ) : null}
          <Card style={styles.links}>
            <LinkRow
              icon={<IconSync size={22} color={colour.orange600} />}
              title="Updates"
              detail={
                [
                  screen.data.needsAttention ? `${screen.data.needsAttention} need attention` : null,
                  screen.data.problems
                    ? `${screen.data.problems} problem${screen.data.problems === 1 ? "" : "s"}`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ") || "Every change Mastore sends to your marketplaces"
              }
              alert={screen.data.needsAttention + screen.data.problems > 0}
              onPress={() => router.push("/updates")}
            />
            <View style={styles.divider} />
            <LinkRow
              icon={<IconReturn size={22} color={colour.orange600} />}
              title="Returns"
              detail={
                screen.data.returnsToDecide
                  ? `${screen.data.returnsToDecide} to decide`
                  : "Returned items wait here until you decide"
              }
              alert={screen.data.returnsToDecide > 0}
              onPress={() => router.push("/returns")}
            />
          </Card>
          {screen.data.sales ? (
            <SalesView
              s={screen.data.sales}
              days={days}
              onDays={setDays}
              // The figures shown are for another period until the new ones arrive.
              loading={screen.data.sales.days !== days}
            />
          ) : null}
        </>
      ) : null}
    </Screen>
  );
}

function LinkRow({
  icon,
  title,
  detail,
  alert,
  onPress,
}: {
  icon: React.ReactNode;
  title: string;
  detail: string;
  alert: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${detail}`}
      onPress={onPress}
      style={({ pressed }) => [styles.linkRow, pressed ? styles.pressed : null]}
    >
      {icon}
      <View style={styles.flex}>
        <Text variant="bodyStrong">{title}</Text>
        <View style={styles.line}>
          {alert ? <IconAlert size={16} color={colour.warnInk} /> : null}
          <Text variant="small" tone="ink2" style={styles.flex}>
            {detail}
          </Text>
        </View>
      </View>
      <IconChevron size={18} color={colour.ink3} />
    </Pressable>
  );
}

/** The web's Sales page: period, four figures, revenue by day, by marketplace, best sellers. */
function SalesView({
  s,
  days,
  onDays,
  loading,
}: {
  s: Sales;
  days: number;
  onDays: (d: (typeof PERIODS)[number]) => void;
  loading: boolean;
}) {
  const { width } = useWindowDimensions();
  const tileWidth = Math.floor((width - space.xl * 2 - space.m) / 2);
  return (
    <>
      <View style={styles.head}>
        <Text variant="title" accessibilityRole="header">
          Sales
        </Text>
        <View style={styles.periods} accessibilityRole="tablist">
          {PERIODS.map((p) => (
            <Pressable
              key={p}
              accessibilityRole="tab"
              accessibilityState={{ selected: p === days }}
              onPress={() => onDays(p)}
              hitSlop={{ top: 3, bottom: 3 }}
              style={[styles.period, p === days ? styles.periodOn : null]}
            >
              <Text variant="smallStrong" tone={p === days ? "white" : "ink2"}>
                {p} days
              </Text>
            </Pressable>
          ))}
        </View>
      </View>
      <Text variant="small" tone="ink2" accessibilityLiveRegion="polite">
        {loading
          ? `Loading the last ${days} days…`
          : "Item prices before marketplace fees and postage. Cancelled and returned items are taken off."}
      </Text>
      <View style={styles.grid}>
        {s.tiles.map((t) => (
          <View
            key={t.label}
            style={[styles.tile, { width: tileWidth }]}
            accessible
            accessibilityLabel={`${t.label}: ${t.value}`}
          >
            <Text variant="small" tone="ink2">
              {t.label}
            </Text>
            <Text variant="title" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
              {t.value}
            </Text>
            <Text variant="small" tone={t.change ? (t.change.up ? "okInk" : "badInk") : "ink3"}>
              {t.change?.text ?? t.hint ?? "No earlier figures yet"}
            </Text>
          </View>
        ))}
      </View>
      <RevenueByDay s={s} days={s.days} />
      <Text variant="title" accessibilityRole="header">
        By marketplace
      </Text>
      <Card style={styles.list}>
        {s.byMarketplace.length === 0 ? (
          <Text tone="ink2" style={styles.pad}>
            Nothing sold yet in this period.
          </Text>
        ) : (
          s.byMarketplace.map((m, i) => (
            <View key={m.channel} style={[styles.pad, i > 0 ? styles.divider : null, styles.gap]}>
              <View style={styles.row}>
                <ChannelChip channel={m.channel} name={m.channelName} />
                <Text variant="bodyStrong">{m.revenue}</Text>
              </View>
              <View style={styles.track}>
                <View style={[styles.fill, { width: `${m.share}%` }]} />
              </View>
              <Text variant="small" tone="ink2">
                {m.orders} order{m.orders === 1 ? "" : "s"} · {m.units} item{m.units === 1 ? "" : "s"} · {m.share}% of
                revenue
              </Text>
            </View>
          ))
        )}
      </Card>
      {s.best ? (
        <Text variant="small" tone="ink2">
          {s.best}
        </Text>
      ) : null}
      <Text variant="title" accessibilityRole="header">
        Best sellers
      </Text>
      <Card style={styles.list}>
        {s.bestSellers.length === 0 ? (
          <Text tone="ink2" style={styles.pad}>
            Your best sellers will show here.
          </Text>
        ) : (
          s.bestSellers.map((b, i) => (
            <Pressable
              key={b.productId ?? `${b.title}-${i}`}
              accessibilityRole={b.productId ? "button" : "text"}
              disabled={!b.productId}
              onPress={() => b.productId && router.push(`/product/${b.productId}`)}
              style={({ pressed }) => [
                styles.pad,
                styles.row,
                i > 0 ? styles.divider : null,
                pressed ? styles.pressed : null,
              ]}
            >
              <Text variant="small" tone="ink3" style={styles.rank}>
                {i + 1}
              </Text>
              <Text style={styles.flex} numberOfLines={2}>
                {b.title}
              </Text>
              <Text variant="small" tone="ink2">
                {b.units} sold · {b.revenue}
              </Text>
            </Pressable>
          ))
        )}
      </Card>
    </>
  );
}

/**
 * Revenue by day: one series of bars from a zero baseline, no legend (the title names it), a 2-point
 * gap between bars, rounded tops. Tap a bar for its day; screen readers get the days as text.
 */
function RevenueByDay({ s, days }: { s: Sales; days: number }) {
  const [picked, setPicked] = useState<number | null>(null);
  const [width, setWidth] = useState(0);
  const max = Math.max(1, ...s.daily.map((d) => d.revenueMinor));
  const total = s.daily.reduce((n, d) => n + d.revenueMinor, 0);
  const sel = picked === null ? null : s.daily[picked];
  return (
    <Card>
      <Text variant="bodyStrong" accessibilityRole="header">
        Revenue by day
      </Text>
      {total === 0 ? (
        <Text tone="ink2" style={styles.center}>
          No sales in the last {days} days yet. They appear here as they happen.
        </Text>
      ) : (
        <>
          <Text variant="small" tone="ink2" accessibilityLiveRegion="polite">
            {sel
              ? `${sel.label}: ${sel.revenue} · ${sel.units} item${sel.units === 1 ? "" : "s"}`
              : "Tap a day for its figures."}
          </Text>
          {/* One target for the whole chart: a tap picks the nearest day, however thin its bar (90 days). */}
          <Pressable
            accessibilityRole="image"
            accessibilityHint="Tap a day to read its figures"
            style={styles.chart}
            onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
            onPress={(e) => {
              if (!width) return;
              const i = Math.min(
                s.daily.length - 1,
                Math.max(0, Math.floor((e.nativeEvent.locationX / width) * s.daily.length)),
              );
              setPicked(i === picked ? null : i);
            }}
            accessible
            accessibilityLabel={`Revenue by day for the last ${days} days. ${s.daily
              .filter((d) => d.revenueMinor > 0)
              .map((d) => `${d.label}: ${d.revenue}`)
              .join(". ")}.${s.daily.some((d) => d.revenueMinor === 0) ? " Every other day: nothing sold." : ""}`}
          >
            {s.daily.map((d, i) => (
              <View key={d.day} style={styles.barSlot} pointerEvents="none">
                <View
                  style={[
                    styles.bar,
                    {
                      height: d.revenueMinor === 0 ? 2 : `${Math.max(2, (d.revenueMinor / max) * 100)}%`,
                      opacity: d.revenueMinor === 0 ? 0.25 : picked === null || picked === i ? 1 : 0.45,
                    },
                  ]}
                />
              </View>
            ))}
          </Pressable>
          <View style={styles.axis}>
            <Text variant="caption" tone="ink3">
              {s.daily[0]?.label}
            </Text>
            <Text variant="caption" tone="ink3">
              Peak {s.peak}
            </Text>
            <Text variant="caption" tone="ink3">
              {s.daily.at(-1)?.label}
            </Text>
          </View>
        </>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  links: { paddingVertical: 0, paddingHorizontal: 0, gap: 0 },
  linkRow: { flexDirection: "row", alignItems: "center", gap: space.m, padding: space.l, minHeight: TOUCH },
  line: { flexDirection: "row", alignItems: "center", gap: space.xs },
  divider: { borderTopWidth: StyleSheet.hairlineWidth * 2, borderTopColor: colour.line },
  pressed: { backgroundColor: colour.sunk },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: space.s },
  periods: {
    flexDirection: "row",
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colour.line,
    backgroundColor: colour.surface,
    padding: 3,
  },
  period: { minHeight: TOUCH - 6, paddingHorizontal: 12, borderRadius: 999, justifyContent: "center" },
  periodOn: { backgroundColor: colour.ink },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: space.m },
  tile: {
    backgroundColor: colour.surface,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth * 2,
    borderColor: colour.line,
    padding: space.l,
    gap: 4,
    ...shadow.card,
  },
  list: { paddingVertical: 0, paddingHorizontal: 0, gap: 0 },
  pad: { padding: space.l },
  gap: { gap: space.s },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.m },
  track: { height: 8, borderRadius: 4, backgroundColor: colour.sunk, overflow: "hidden" },
  fill: { height: 8, borderRadius: 4, backgroundColor: colour.orange600 },
  rank: { width: 20 },
  center: { textAlign: "center", paddingVertical: space.xl },
  chart: { height: 160, flexDirection: "row", alignItems: "flex-end", gap: 2 },
  barSlot: { flex: 1, height: "100%", justifyContent: "flex-end" },
  bar: { width: "100%", borderTopLeftRadius: 4, borderTopRightRadius: 4, backgroundColor: colour.orange600 },
  axis: {
    flexDirection: "row",
    justifyContent: "space-between",
    borderTopWidth: 1,
    borderTopColor: colour.line,
    paddingTop: space.s,
  },
});
