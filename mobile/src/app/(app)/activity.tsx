import type { ActivityItem, ActivityResponse } from "@contract/app-v1";
import { router } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ApiError, api } from "../../lib/api";
import { colour, space } from "../../theme/tokens";
import { Back } from "../../ui/Back";
import { Button } from "../../ui/Button";
import { IconAlert, IconChevron } from "../../ui/icons";
import { Notice, Skeleton } from "../../ui/primitives";
import { Text } from "../../ui/Text";

/** All activity, newest first, loading more as it scrolls (the web's /app/sync/activity). Lines about a product open it. */
export default function Activity() {
  const insets = useSafeAreaInsets();
  const [items, setItems] = useState<ActivityItem[] | null>(null);
  const [next, setNext] = useState<number | null>(0);
  const [error, setError] = useState<string | null>(null);
  // An older page that failed: shown at the foot of the list with Try again, where the seller is.
  const [moreFailed, setMoreFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  // A refresh supersedes a page still loading; an older page waits for nothing else.
  const generation = useRef(0);
  const paging = useRef(false);

  const load = useCallback(async (offset: number) => {
    if (offset > 0 && paging.current) return;
    const gen = offset === 0 ? ++generation.current : generation.current;
    if (offset > 0) paging.current = true;
    try {
      const r = await api<ActivityResponse>(`activity?offset=${offset}`);
      if (gen !== generation.current) return;
      setItems((cur) => {
        const base = offset === 0 ? [] : (cur ?? []);
        const seen = new Set(base.map((a) => a.id));
        return [...base, ...r.items.filter((a) => !seen.has(a.id))];
      });
      setNext(r.next);
      setError(null);
      setMoreFailed(false);
    } catch (e) {
      if (gen !== generation.current) return;
      if (offset > 0) setMoreFailed(true);
      else setError(e instanceof ApiError ? e.message : "Mastore couldn't load this just now.");
    } finally {
      if (offset > 0) paging.current = false;
      if (gen === generation.current) setRefreshing(false);
    }
  }, []);
  useEffect(() => {
    void load(0);
  }, [load]);

  return (
    <FlatList
      style={styles.fill}
      data={items ?? []}
      keyExtractor={(a) => a.id}
      contentContainerStyle={{
        paddingTop: insets.top + space.l,
        paddingBottom: insets.bottom + space.xxl,
        paddingHorizontal: space.xl,
      }}
      ListHeaderComponent={
        <View style={styles.head}>
          <Back label="Back" fallback="/updates" />
          <Text variant="largeTitle" accessibilityRole="header">
            All activity
          </Text>
          <Text tone="ink2">Sales, stock changes and every update Mastore sent, newest first.</Text>
          {error ? <Notice kind="error">{error}</Notice> : null}
          {error && items === null ? <Button label="Try again" onPress={() => void load(0)} /> : null}
        </View>
      }
      ListEmptyComponent={
        items === null && !error ? (
          <View style={styles.head}>
            <Skeleton height={56} />
            <Skeleton height={56} />
            <Skeleton height={56} />
          </View>
        ) : items?.length === 0 ? (
          <Text tone="ink2">
            No activity yet. Sales, stock changes and every update Mastore sends show here as they happen.
          </Text>
        ) : undefined
      }
      ListFooterComponent={
        moreFailed ? (
          <View style={styles.head}>
            <Notice kind="error">Older activity didn't load.</Notice>
            <Button tone="secondary" label="Try again" onPress={() => next !== null && void load(next)} />
          </View>
        ) : next !== null && items?.length ? (
          <Skeleton height={56} />
        ) : undefined
      }
      onEndReached={() => {
        if (next !== null && items?.length && !moreFailed) void load(next);
      }}
      onEndReachedThreshold={0.5}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true);
            void load(0);
          }}
          tintColor={colour.orange600}
          colors={[colour.orange600]}
        />
      }
      renderItem={({ item: a, index }) => {
        const body = (
          <>
            <Text variant="small" tone="ink3">
              {a.when}
            </Text>
            <View style={styles.message}>
              {a.level !== "info" ? (
                <IconAlert size={18} color={a.level === "error" ? colour.badInk : colour.warnInk} />
              ) : null}
              <Text style={styles.flexText}>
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
        const style = [styles.row, index > 0 ? styles.divider : null];
        return a.productId ? (
          <Pressable
            accessibilityRole="button"
            accessibilityHint="Opens the product"
            onPress={() => router.push(`/product/${a.productId}`)}
            style={({ pressed }) => [...style, pressed ? styles.pressed : null]}
          >
            {body}
          </Pressable>
        ) : (
          <View style={style}>{body}</View>
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: colour.page },
  head: { gap: space.m, marginBottom: space.m },
  row: { paddingVertical: space.m, gap: 2 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth * 2, borderTopColor: colour.line },
  message: { flexDirection: "row", gap: space.s, alignItems: "flex-start" },
  flexText: { flex: 1 },
  pressed: { opacity: 0.7 },
});
