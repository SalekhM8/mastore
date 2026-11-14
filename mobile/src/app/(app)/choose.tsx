import { router } from "expo-router";
import { useMemo, useState } from "react";
import { FlatList, Pressable, StyleSheet, TextInput, View } from "react-native";
import { handoff } from "../../lib/handoff";
import { colour, radius, space, TOUCH, type } from "../../theme/tokens";
import { Button } from "../../ui/Button";
import { IconCheck, IconSearch } from "../../ui/icons";
import { Notice } from "../../ui/primitives";
import { Text } from "../../ui/Text";

/**
 * Choose one value for a marketplace's question (Sell on): a searchable list of what it accepts, and,
 * where the values are only suggestions, the seller's own words.
 */
export default function Choose() {
  // Read once: the opener set it just before pushing this sheet.
  const [spec] = useState(() => handoff.chooser());
  const [q, setQ] = useState("");
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    const all = spec?.options ?? [];
    return t ? all.filter((o) => o.label.toLowerCase().includes(t) || o.value.toLowerCase().includes(t)) : all;
  }, [q, spec]);
  if (!spec) {
    return (
      <View style={styles.body}>
        <Notice>Nothing to choose here any more.</Notice>
        <Button tone="plain" label="Close" onPress={() => router.back()} />
      </View>
    );
  }
  const choose = (v: string) => {
    spec.onChoose(v);
    router.back();
  };
  return (
    <View style={styles.fill}>
      {/* Kept as one real view: the sheet sizes its list below the single view above it. Flattened, the
          title and search count as separate views and the list is laid over them. */}
      <View style={styles.head} collapsable={false}>
        <Text variant="title" accessibilityRole="header">
          {spec.title}
        </Text>
        <View style={styles.search}>
          <IconSearch size={20} color={colour.ink3} />
          <TextInput
            value={q}
            onChangeText={setQ}
            placeholder={spec.allowCustom ? "Search, or type your own" : "Search"}
            placeholderTextColor={colour.ink3}
            accessibilityLabel={spec.allowCustom ? "Search, or type your own" : "Search"}
            autoCorrect={false}
            style={styles.input}
            returnKeyType="done"
            onSubmitEditing={() => {
              if (spec.allowCustom && q.trim()) choose(q.trim());
            }}
          />
        </View>
        {spec.allowCustom && q.trim() && !shown.some((o) => o.value === q.trim()) ? (
          <Button tone="secondary" label={`Use "${q.trim()}"`} onPress={() => choose(q.trim())} />
        ) : null}
      </View>
      <FlatList
        data={shown}
        keyExtractor={(o) => o.value}
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={
          <Text tone="ink2" style={styles.empty}>
            No matches.
          </Text>
        }
        renderItem={({ item, index }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: item.value === spec.current }}
            onPress={() => choose(item.value)}
            style={({ pressed }) => [styles.row, index > 0 ? styles.divider : null, pressed ? styles.pressed : null]}
          >
            <Text variant={item.value === spec.current ? "bodyStrong" : "body"} style={styles.flex}>
              {item.label}
            </Text>
            {item.value === spec.current ? <IconCheck size={20} color={colour.orange600} /> : null}
          </Pressable>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  body: { padding: space.xl, gap: space.l },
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
  row: {
    minHeight: TOUCH,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: space.xl,
    paddingVertical: 10,
  },
  divider: { borderTopWidth: 1, borderTopColor: colour.line },
  pressed: { backgroundColor: colour.sunk },
  flex: { flex: 1 },
  empty: { padding: space.xl },
});
