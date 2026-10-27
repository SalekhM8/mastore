import type { ProductRow, ProductsResponse } from "@contract/app-v1";
import { FlashList } from "@shopify/flash-list";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BackHandler, Pressable, RefreshControl, StyleSheet, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFlash } from "../../../lib/flash";
import { STOCK_LABEL, setProductFilters, useProductFilters } from "../../../lib/productFilters";
import { useMe } from "../../../lib/session";
import { useProductList } from "../../../lib/useProductList";
import { colour, radius, space, TOUCH, type } from "../../../theme/tokens";
import { Button } from "../../../ui/Button";
import { IconArrowRight, IconBox, IconSearch } from "../../../ui/icons";
import { ProductListRow } from "../../../ui/ProductListRow";
import { Card, Notice, Skeleton } from "../../../ui/primitives";
import { Text } from "../../../ui/Text";

/** Products: the web's /app/catalogue for the phone. */
export default function Products() {
  const insets = useSafeAreaInsets();
  const me = useMe();
  const filters = useProductFilters();
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  // Search as the seller types, once they pause.
  useEffect(() => {
    const t = setTimeout(() => setQ(text), 300);
    return () => clearTimeout(t);
  }, [text]);
  // Filters name one workspace's marketplaces: another workspace starts clear.
  const workspace = useRef(me.workspace.id);
  useEffect(() => {
    if (workspace.current === me.workspace.id) return;
    workspace.current = me.workspace.id;
    setProductFilters({ stock: null, market: null });
    setText("");
  }, [me.workspace.id]);

  const { state, refresh, loadMore } = useProductList(q, filters);
  // Publish many: the products ticked, or null when not choosing.
  const [selecting, setSelecting] = useState<Set<string> | null>(null);
  // Android's back leaves choosing before it leaves the screen.
  useFocusEffect(
    useCallback(() => {
      if (!selecting) return;
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        setSelecting(null);
        return true;
      });
      return () => sub.remove();
    }, [selecting]),
  );
  // "… removed. 2 listings being ended." after removing a product, until the list is left.
  const [flash, clearFlash] = useFlash("products");
  useFocusEffect(useCallback(() => clearFlash, [clearFlash]));
  const ready = state.status === "ready" ? state : null;
  const filtered = Boolean(q.trim() || filters.stock || filters.market);

  const header = (
    <View style={[styles.header, { paddingTop: insets.top + space.l }]}>
      <View style={styles.titleRow}>
        <View style={styles.flex}>
          {ready ? (
            <Text variant="small" tone="ink2">
              {ready.meta.total} product{ready.meta.total === 1 ? "" : "s"}
              {filtered ? " match" : ""}
            </Text>
          ) : null}
          <Text variant="largeTitle" accessibilityRole="header">
            Products
          </Text>
        </View>
        <Button tone="plain" label="Removed" onPress={() => router.push("/removed")} />
      </View>
      <View style={styles.actionsRow}>
        {selecting ? (
          <>
            <Text variant="small" tone="ink2" style={styles.flex}>
              Tick up to 100 products to publish them together. {selecting.size} ticked.
            </Text>
            <Button tone="plain" label="Cancel" onPress={() => setSelecting(null)} />
          </>
        ) : (
          <>
            <View style={styles.flex}>
              <Button tone="secondary" label="Add new" onPress={() => router.push("/new")} />
            </View>
            <View style={styles.flex}>
              <Button tone="tertiary" label="Scan" onPress={() => router.push("/scan")} />
            </View>
            <Button tone="plain" label="Select" onPress={() => setSelecting(new Set())} />
          </>
        )}
      </View>
      <View style={styles.searchRow}>
        <View style={styles.search}>
          <IconSearch size={20} color={colour.ink3} />
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder="Title, SKU or barcode"
            placeholderTextColor={colour.ink3}
            accessibilityLabel="Search products"
            returnKeyType="search"
            autoCorrect={false}
            autoCapitalize="none"
            clearButtonMode="while-editing"
            style={styles.searchInput}
          />
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Filter${filters.stock || filters.market ? ", filters on" : ""}`}
          onPress={() => router.push("/filter")}
          style={({ pressed }) => [
            styles.filter,
            filters.stock || filters.market ? styles.filterOn : null,
            pressed ? styles.pressed : null,
          ]}
        >
          <Text variant="bodyStrong">Filter</Text>
        </Pressable>
      </View>
      {ready ? <FilterSummary meta={ready.meta} /> : null}
      {ready && ready.meta.importedToCheck > 0 ? <ImportCheckBanner n={ready.meta.importedToCheck} /> : null}
      {flash ? <Notice kind={flash.kind}>{flash.text}</Notice> : null}
      {ready?.error ? (
        <Notice kind={ready.error.code === "offline" ? "info" : "error"}>{ready.error.message}</Notice>
      ) : null}
    </View>
  );

  return (
    <View style={styles.screen}>
      <FlashList<ProductRow>
        data={ready?.items ?? []}
        keyExtractor={(p) => p.id}
        renderItem={({ item }) => (
          <ProductListRow
            p={item}
            selecting={!!selecting}
            selected={!!selecting?.has(item.id)}
            onToggle={() =>
              setSelecting((cur) => {
                const n = new Set(cur ?? []);
                if (n.has(item.id)) n.delete(item.id);
                else if (n.size < 100) n.add(item.id);
                return n;
              })
            }
          />
        )}
        extraData={selecting}
        ItemSeparatorComponent={Separator}
        ListHeaderComponent={header}
        ListEmptyComponent={
          state.status === "loading" ? (
            <ListLoading />
          ) : state.status === "error" ? (
            <View style={styles.pad}>
              <Notice kind="error">{state.error.message}</Notice>
              <Button label="Try again" onPress={() => void refresh()} />
            </View>
          ) : (
            <Empty
              filtered={filtered}
              onClear={() => {
                setText("");
                setProductFilters({ stock: null, market: null });
              }}
            />
          )
        }
        ListFooterComponent={
          ready?.loadingMore ? (
            <View accessible accessibilityLabel="Loading more products">
              <SkeletonRow />
            </View>
          ) : null
        }
        onEndReached={() => void loadMore()}
        onEndReachedThreshold={0.6}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={
          <RefreshControl
            refreshing={!!ready?.refreshing}
            onRefresh={() => void refresh()}
            tintColor={colour.orange600}
            colors={[colour.orange600]}
            progressViewOffset={insets.top}
          />
        }
        // Room for the floating tab bar, so the last row is never under it.
        contentContainerStyle={{ paddingBottom: insets.bottom + (selecting ? 180 : 96) }}
      />
      {selecting ? (
        <View style={[styles.dock, { bottom: insets.bottom + 88 }]}>
          <Button
            label={
              selecting.size ? `Publish ${selecting.size} product${selecting.size === 1 ? "" : "s"}` : "Tick products"
            }
            disabled={selecting.size === 0}
            onPress={() => {
              const ids = [...selecting];
              setSelecting(null);
              router.push(`/publish-many?ids=${ids.join(",")}`);
            }}
          />
        </View>
      ) : null}
    </View>
  );
}

function Separator() {
  return <View style={styles.separator} />;
}

/** What the list is filtered by, in words, with Clear. */
function FilterSummary({ meta }: { meta: Omit<ProductsResponse, "items" | "next"> }) {
  const f = useProductFilters();
  const m = f.market ? /^(on|off):(.+)$/.exec(f.market) : null;
  const account = m ? meta.accounts.find((a) => a.id === m[2]) : undefined;
  const parts = [
    f.stock ? STOCK_LABEL[f.stock] : null,
    account ? `${m?.[1] === "on" ? "Listed on" : "Not listed on"} ${account.channelName}` : null,
  ].filter(Boolean);
  if (parts.length === 0) return null;
  return (
    <View style={styles.summary}>
      <Text variant="small" tone="ink2" style={styles.flex}>
        Showing: {parts.join(" · ")}
      </Text>
      <Button tone="plain" label="Clear" onPress={() => setProductFilters({ stock: null, market: null })} />
    </View>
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

function Empty({ filtered, onClear }: { filtered: boolean; onClear: () => void }) {
  const isOwner = useMe().role === "owner";
  return (
    <View style={styles.pad}>
      <Card style={styles.empty}>
        <IconBox size={40} color={colour.orange600} />
        {filtered ? (
          <>
            <Text variant="bodyStrong">No products match</Text>
            <Text tone="ink2" style={styles.center}>
              Try a different search or filter, or show all products.
            </Text>
            <Button tone="secondary" label="Show all products" onPress={onClear} />
          </>
        ) : (
          <>
            <Text variant="bodyStrong">No products yet</Text>
            <Text tone="ink2" style={styles.center}>
              {isOwner
                ? "Add your first product here, or connect a marketplace to bring in what you already sell there."
                : "Add your first product here. What the workspace already sells comes in once the owner connects a marketplace."}
            </Text>
            <Button label="Add new" onPress={() => router.push("/new")} />
            {isOwner ? (
              <Button tone="secondary" label="Connect a marketplace" onPress={() => router.navigate("/marketplaces")} />
            ) : null}
          </>
        )}
      </Card>
    </View>
  );
}

function ListLoading() {
  const rows = useMemo(() => [0, 1, 2, 3, 4, 5], []);
  return (
    <View accessibilityLabel="Loading products" accessible>
      {rows.map((i) => (
        <SkeletonRow key={i} />
      ))}
    </View>
  );
}

function SkeletonRow() {
  return (
    <View style={styles.skeletonRow}>
      <Skeleton width={56} height={56} r={radius.tag} />
      <View style={styles.main}>
        <Skeleton width="80%" height={18} />
        <Skeleton width="45%" height={14} />
        <Skeleton width="60%" height={24} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colour.page },
  flex: { flex: 1 },
  header: { paddingHorizontal: space.xl, paddingBottom: space.m, gap: space.m },
  titleRow: { flexDirection: "row", alignItems: "flex-end", gap: space.s },
  searchRow: { flexDirection: "row", gap: space.s },
  actionsRow: { flexDirection: "row", alignItems: "center", gap: space.s },
  dock: { position: "absolute", left: space.xl, right: space.xl },
  search: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: space.s,
    minHeight: TOUCH,
    borderRadius: radius.field,
    borderWidth: 1,
    borderColor: colour.line,
    backgroundColor: colour.surface,
    paddingHorizontal: 12,
  },
  searchInput: { ...type.body, flex: 1, minHeight: TOUCH, color: colour.ink },
  filter: {
    minHeight: TOUCH,
    paddingHorizontal: space.l,
    borderRadius: radius.field,
    borderWidth: 1,
    borderColor: colour.line,
    backgroundColor: colour.surface,
    alignItems: "center",
    justifyContent: "center",
  },
  filterOn: { borderColor: colour.orange600, borderWidth: 2, paddingHorizontal: space.l - 1 },
  pressed: { opacity: 0.85 },
  summary: { flexDirection: "row", alignItems: "center", gap: space.s },
  banner: { backgroundColor: colour.orange100, borderRadius: radius.field, padding: space.l, gap: space.s },
  bannerPressed: { backgroundColor: colour.orange200 },
  bannerAction: { flexDirection: "row", alignItems: "center", gap: space.xs },
  separator: {
    height: StyleSheet.hairlineWidth * 2,
    backgroundColor: colour.line,
    marginLeft: space.xl + 56 + space.m,
  },
  pad: { paddingHorizontal: space.xl, gap: space.l },
  empty: { alignItems: "center", paddingVertical: space.xxl },
  center: { textAlign: "center" },
  skeletonRow: { flexDirection: "row", gap: space.m, paddingVertical: space.m, paddingHorizontal: space.xl },
  main: { flex: 1, gap: 8 },
});
