import type { HomeResponse } from "@contract/app-v1";
import { theOwner } from "@contract/app-v1";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useFlash } from "../../../lib/flash";
import { useMe } from "../../../lib/session";
import { useScreen } from "../../../lib/useScreen";
import { colour, radius, space } from "../../../theme/tokens";
import { Button } from "../../../ui/Button";
import { CancelRequests } from "../../../ui/CancelRequests";
import { IconAlert, IconArrowRight, IconBell, IconChevron, IconLink, IconSync, IconTag } from "../../../ui/icons";
import { MarketplaceTrouble } from "../../../ui/MarketplaceTrouble";
import { NotifyOffer } from "../../../ui/NotifyOffer";
import { Card, Notice, Screen, Skeleton } from "../../../ui/primitives";
import { Stat, useStatWidth } from "../../../ui/Stat";
import { Text } from "../../../ui/Text";
import { UnlockOffer } from "../../../ui/UnlockOffer";

/**
 * Where each Home card and banner leads.
 */
const GO = {
  marketplaces: "/marketplaces",
  products: "/products",
  importCheck: "/import-check",
  updates: "/updates",
  returns: "/returns",
  activity: "/activity",
} as const;

/** Home: the web Dashboard, feature for feature, for the phone. */
export default function Home() {
  const me = useMe();
  const screen = useScreen<HomeResponse>("home");
  // "You have left …", after leaving another workspace; gone once Home is left.
  const [flash, clearFlash] = useFlash("home");
  useFocusEffect(useCallback(() => clearFlash, [clearFlash]));

  return (
    <Screen
      tabBar
      refreshing={screen.status === "ready" && screen.refreshing}
      onRefresh={screen.status === "ready" ? screen.refresh : undefined}
    >
      <Text variant="largeTitle" accessibilityRole="header">
        {me.workspace.name}
      </Text>
      {flash ? <Notice kind={flash.kind}>{flash.text}</Notice> : null}
      <UnlockOffer />
      <NotifyOffer />
      {screen.status === "loading" ? <HomeLoading /> : null}
      {screen.status === "error" ? (
        <>
          <Notice kind="error">{screen.error.message}</Notice>
          <RetryButton onPress={screen.refresh} />
        </>
      ) : null}
      {screen.status === "ready" ? (
        <>
          {screen.error ? (
            <Notice kind={screen.error.code === "offline" ? "info" : "error"}>{screen.error.message}</Notice>
          ) : null}
          <HomeBody home={screen.data} reload={screen.reload} />
        </>
      ) : null}
    </Screen>
  );
}

function RetryButton({ onPress }: { onPress: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      label="Try again"
      busy={busy}
      onPress={async () => {
        setBusy(true);
        await onPress();
        setBusy(false);
      }}
    />
  );
}

function HomeBody({ home, reload }: { home: HomeResponse; reload: () => Promise<void> }) {
  const me = useMe();
  const isOwner = me.role === "owner";
  const s = home.stats;
  const icon = (I: typeof IconLink) => <I size={22} color={colour.orange600} />;
  return (
    <>
      {s.importedToCheck > 0 ? <ImportCheckBanner n={s.importedToCheck} /> : null}
      {home.trouble?.length ? <MarketplaceTrouble trouble={home.trouble} /> : null}
      {home.cancelRequests.length > 0 ? <CancelRequests requests={home.cancelRequests} onChanged={reload} /> : null}

      <View style={styles.grid}>
        <Stat
          label="Marketplaces"
          value={s.marketplaces}
          icon={icon(IconLink)}
          onPress={() => router.navigate(GO.marketplaces)}
        />
        <Stat
          label="Listings synced"
          value={s.listingsSynced}
          icon={icon(IconTag)}
          onPress={() => router.navigate(GO.products)}
        />
        {s.importedToCheck > 0 ? (
          <Stat
            label="Imported listings to check"
            value={s.importedToCheck}
            icon={icon(IconTag)}
            tone="warn"
            onPress={() => router.push(GO.importCheck)}
          />
        ) : null}
        <Stat
          label="Updates waiting"
          value={s.updatesWaiting}
          icon={icon(IconSync)}
          onPress={() => router.push(`${GO.updates}?section=recent`)}
        />
        <Stat
          label="Stopped updates"
          value={s.needsAttention}
          icon={icon(IconAlert)}
          tone={s.needsAttention > 0 ? "bad" : "default"}
          onPress={() => router.push(`${GO.updates}?section=stopped`)}
        />
        <Stat
          label="Problems"
          value={s.problems}
          icon={icon(IconBell)}
          tone={s.problems > 0 ? "warn" : "default"}
          onPress={() => router.push(`${GO.updates}?section=problems`)}
        />
        {s.returnsToDecide > 0 ? (
          <Stat
            label="Returns to decide"
            value={s.returnsToDecide}
            icon={icon(IconAlert)}
            tone="warn"
            onPress={() => router.push(GO.returns)}
          />
        ) : null}
      </View>

      <View style={styles.sectionHead}>
        <Text variant="title" accessibilityRole="header">
          Activity
        </Text>
        {home.activity.length > 0 ? (
          <Button tone="plain" label="See all" onPress={() => router.push(GO.activity)} />
        ) : null}
      </View>
      {home.activity.length === 0 ? (
        <Card style={styles.empty}>
          <IconSync size={40} color={colour.orange600} />
          <Text variant="bodyStrong">No activity yet</Text>
          <Text tone="ink2" style={styles.center}>
            Sales, stock changes and every update Mastore sends will show up here as they happen.
          </Text>
          {isOwner ? (
            <Button tone="secondary" label="Connect a marketplace" onPress={() => router.navigate(GO.marketplaces)} />
          ) : (
            <Text tone="ink2" style={styles.center}>
              Nothing will until a marketplace is connected, which only the workspace owner can do. Ask{" "}
              {theOwner(me.ownerEmail)} to connect one.
            </Text>
          )}
        </Card>
      ) : (
        <Card style={styles.list}>
          {home.activity.map((a, i) => {
            const body = (
              <>
                <Text variant="small" tone="ink3">
                  {a.when}
                </Text>
                <View style={styles.message}>
                  {/* Warnings and errors carry an icon, not small coloured text (contrast). */}
                  {a.level !== "info" ? (
                    <IconAlert size={18} color={a.level === "error" ? colour.badInk : colour.warnInk} />
                  ) : null}
                  <Text style={styles.flex}>
                    {a.message}
                    {a.by ? (
                      <Text variant="small" tone="ink3">
                        {` · by ${a.by}`}
                      </Text>
                    ) : null}
                  </Text>
                  {a.productId ? <IconChevron size={18} color={colour.ink3} /> : null}
                </View>
              </>
            );
            const style = [styles.row, i > 0 ? styles.divider : null];
            // A line about a product opens it, as the web's activity links do.
            return a.productId ? (
              <Pressable
                key={a.id}
                accessibilityRole="button"
                accessibilityHint="Opens the product"
                onPress={() => router.push(`/product/${a.productId}`)}
                style={({ pressed }) => [...style, pressed ? styles.rowPressed : null]}
              >
                {body}
              </Pressable>
            ) : (
              <View key={a.id} style={style}>
                {body}
              </View>
            );
          })}
        </Card>
      )}
    </>
  );
}

function ImportCheckBanner({ n }: { n: number }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push("/import-check")}
      style={({ pressed }) => [styles.banner, pressed ? styles.bannerPressed : null]}
    >
      <Text>
        <Text variant="bodyStrong">
          {n} imported listing{n === 1 ? " is" : "s are"} waiting for a quick check
        </Text>{" "}
        before Mastore keeps {n === 1 ? "it" : "them"} in sync.
      </Text>
      <View style={styles.bannerAction}>
        <Text variant="bodyStrong">Check imported listings</Text>
        <IconArrowRight size={18} color={colour.orange600} />
      </View>
    </Pressable>
  );
}

function HomeLoading() {
  const width = useStatWidth();
  return (
    <>
      <View style={styles.grid}>
        {[0, 1, 2, 3].map((i) => (
          <View key={i} style={{ width }}>
            <Skeleton height={96} r={radius.card} />
          </View>
        ))}
      </View>
      <Skeleton width="40%" height={28} />
      <Skeleton height={240} r={radius.card} />
    </>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", alignItems: "stretch", gap: space.m },
  sectionHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: space.s },
  list: { paddingVertical: 0, gap: 0 },
  row: { paddingVertical: space.m, gap: 2 },
  rowPressed: { opacity: 0.7 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth * 2, borderTopColor: colour.line },
  message: { flexDirection: "row", gap: space.s, alignItems: "flex-start" },
  flex: { flex: 1 },
  empty: { alignItems: "center", paddingVertical: space.xxl },
  center: { textAlign: "center" },
  banner: { backgroundColor: colour.orange100, borderRadius: radius.field, padding: space.l, gap: space.s },
  bannerPressed: { backgroundColor: colour.orange200 },
  bannerAction: { flexDirection: "row", alignItems: "center", gap: space.xs },
});
