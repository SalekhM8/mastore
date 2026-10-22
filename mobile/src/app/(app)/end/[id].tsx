import type { ProductResponse } from "@contract/app-v1";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useAction } from "../../../lib/action";
import { setFlash } from "../../../lib/flash";
import { useScreen } from "../../../lib/useScreen";
import { colour, radius, space, TOUCH } from "../../../theme/tokens";
import { Button } from "../../../ui/Button";
import { IconCheck } from "../../../ui/icons";
import { Notice, Skeleton } from "../../../ui/primitives";
import { Sheet } from "../../../ui/Sheet";
import { Text } from "../../../ui/Text";

/**
 * End on one marketplace, confirmed first (the web's tick box). From the product page it names the
 * listing; from a swipe on the list the seller picks which marketplace.
 */
export default function EndListing() {
  const { id, listing } = useLocalSearchParams<{ id: string; listing?: string }>();
  const screen = useScreen<ProductResponse>(`products/${id}`);
  const action = useAction();
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const endable = screen.status === "ready" ? screen.data.listedOn.filter((l) => l.canEnd) : [];
  // Opened for one listing, it ends that one or nothing: never another marketplace in its place.
  const chosen = listing
    ? endable.find((l) => l.id === listing)
    : (endable.find((l) => l.id === picked) ?? (endable.length === 1 ? endable[0] : undefined));
  const gone = Boolean(listing) && screen.status === "ready" && !chosen;

  return (
    <Sheet title={chosen && listing ? `End on ${chosen.channelName}` : "End on a marketplace"}>
      {screen.status === "loading" ? <Skeleton height={160} /> : null}
      {screen.status === "error" ? <Notice kind="error">{screen.error.message}</Notice> : null}
      {screen.status === "ready" ? (
        <>
          <Text tone="ink2" numberOfLines={2}>
            {screen.data.title}
          </Text>
          {gone ? (
            <Notice>That listing can't be ended right now. Its row on the product says why.</Notice>
          ) : endable.length === 0 ? (
            <Notice>Nothing here can be ended from Mastore right now.</Notice>
          ) : (
            <>
              {!listing && endable.length > 1 ? (
                <View style={styles.list} accessibilityRole="radiogroup" accessibilityLabel="Marketplace">
                  {endable.map((l, i) => (
                    <Pressable
                      key={l.id}
                      accessibilityRole="radio"
                      accessibilityState={{ checked: chosen?.id === l.id }}
                      onPress={() => setPicked(l.id)}
                      style={({ pressed }) => [
                        styles.choice,
                        i > 0 ? styles.divider : null,
                        pressed ? styles.pressed : null,
                      ]}
                    >
                      <View style={styles.flex}>
                        <Text variant={chosen?.id === l.id ? "bodyStrong" : "body"}>{l.channelName}</Text>
                        <Text variant="small" tone="ink3">
                          {l.accountName}
                        </Text>
                      </View>
                      {chosen?.id === l.id ? <IconCheck size={20} color={colour.orange600} /> : null}
                    </Pressable>
                  ))}
                </View>
              ) : null}
              {chosen ? (
                <Text>
                  End this listing on {chosen.channelName} only. Your stock and other marketplaces stay as they are, and
                  you can publish here again later.
                </Text>
              ) : (
                <Text tone="ink2">Choose the marketplace to end it on.</Text>
              )}
              {error ? <Notice kind="error">{error}</Notice> : null}
              <Button
                tone="danger"
                label={chosen ? `End on ${chosen.channelName}` : "End"}
                disabled={!chosen}
                busy={action.busy}
                onPress={async () => {
                  if (!chosen) return;
                  setError(null);
                  const r = await action.run(`products/${id}/listings/${chosen.id}/end`, { confirm: true });
                  if (!r.ok) {
                    setError(r.error);
                    return;
                  }
                  // Told where it was asked: above Listed on (the row itself goes once it has ended), or on the list.
                  if (listing) setFlash(`listedOn:${id}`, { kind: "ok", text: r.notice });
                  else setFlash("products", { kind: "ok", text: `${screen.data.title}: ${r.notice}` });
                  router.back();
                }}
              />
            </>
          )}
          <Button tone="plain" label="Keep it" onPress={() => router.back()} />
        </>
      ) : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  list: {
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colour.line,
    backgroundColor: colour.surface,
    overflow: "hidden",
  },
  choice: {
    minHeight: TOUCH,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: space.l,
    paddingVertical: 10,
  },
  divider: { borderTopWidth: 1, borderTopColor: colour.line },
  pressed: { backgroundColor: colour.sunk },
  flex: { flex: 1 },
});
