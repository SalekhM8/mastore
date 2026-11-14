import type { CategoriesResponse } from "@contract/app-v1";
import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { FlatList, Pressable, StyleSheet, TextInput, View } from "react-native";
import { ApiError, api } from "../../lib/api";
import { handoff } from "../../lib/handoff";
import { colour, radius, space, TOUCH, type } from "../../theme/tokens";
import { Button } from "../../ui/Button";
import { IconSearch } from "../../ui/icons";
import { Notice, Skeleton } from "../../ui/primitives";
import { Text } from "../../ui/Text";

/**
 * Change a shop's category (Amazon: the catalogue product it lists against), as the web's chooser:
 * Mastore's suggestions first, and a live search on the marketplace from two letters.
 */
export default function Category() {
  const [spec] = useState(() => handoff.category());
  const [q, setQ] = useState("");
  const [results, setResults] = useState(spec?.suggestions ?? []);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);

  useEffect(() => {
    if (!spec) return;
    const text = q.trim();
    if (text.length < 2) {
      setResults(spec.suggestions);
      setSearching(false);
      return;
    }
    const gen = ++generation.current;
    setSearching(true);
    const t = setTimeout(async () => {
      try {
        const r = await api<CategoriesResponse>(`categories?account=${spec.accountId}&q=${encodeURIComponent(text)}`);
        if (gen === generation.current) {
          setResults(r.results);
          setError(null);
        }
      } catch (e) {
        if (gen === generation.current)
          setError(e instanceof ApiError ? e.message : "The search didn't work. Try again.");
      } finally {
        if (gen === generation.current) setSearching(false);
      }
    }, 300);
    return () => clearTimeout(t);
  }, [q, spec]);

  if (!spec) {
    return (
      <View style={styles.head}>
        <Notice>Nothing to choose here any more.</Notice>
        <Button tone="plain" label="Close" onPress={() => router.back()} />
      </View>
    );
  }
  const amazon = spec.label === "Amazon product";
  return (
    <View style={styles.fill}>
      {/* Kept as one real view: the sheet sizes its list below the single view above it. Flattened, the
          title and search count as separate views and the list is laid over them. */}
      <View style={styles.head} collapsable={false}>
        <Text variant="title" accessibilityRole="header">
          {amazon ? "Choose the Amazon product" : "Choose a category"}
        </Text>
        <View style={styles.search}>
          <IconSearch size={20} color={colour.ink3} />
          <TextInput
            value={q}
            onChangeText={setQ}
            placeholder={amazon ? "Search Amazon, or paste a barcode or ASIN" : "Search categories"}
            placeholderTextColor={colour.ink3}
            accessibilityLabel={amazon ? "Search Amazon" : "Search categories"}
            autoCorrect={false}
            style={styles.input}
          />
        </View>
        {error ? <Notice kind="error">{error}</Notice> : null}
        {q.trim().length < 2 && spec.suggestions.length ? (
          <Text variant="small" tone="ink2">
            Mastore's suggestions for this product
          </Text>
        ) : null}
      </View>
      {searching ? (
        <View style={styles.head}>
          <Skeleton height={TOUCH} />
          <Skeleton height={TOUCH} />
        </View>
      ) : (
        <FlatList
          data={results}
          keyExtractor={(c) => c.id}
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={
            <Text tone="ink2" style={styles.empty}>
              {q.trim().length < 2 ? "Type at least two letters to search." : "No matches yet."}
            </Text>
          }
          renderItem={({ item, index }) => (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                spec.onChoose(item);
                router.back();
              }}
              style={({ pressed }) => [styles.row, index > 0 ? styles.divider : null, pressed ? styles.pressed : null]}
            >
              <Text>{item.name}</Text>
            </Pressable>
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  head: { paddingTop: space.xxl, paddingHorizontal: space.xl, paddingBottom: space.m, gap: space.m },
  search: {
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
  input: { ...type.body, flex: 1, minHeight: TOUCH, color: colour.ink },
  row: { minHeight: TOUCH, justifyContent: "center", paddingHorizontal: space.xl, paddingVertical: 10 },
  divider: { borderTopWidth: 1, borderTopColor: colour.line },
  pressed: { backgroundColor: colour.sunk },
  empty: { padding: space.xl },
});
