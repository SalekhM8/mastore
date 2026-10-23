import type { MarketplacesResponse } from "@contract/app-v1";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useAction } from "../../../lib/action";
import { setFlash } from "../../../lib/flash";
import { useScreen } from "../../../lib/useScreen";
import { space } from "../../../theme/tokens";
import { Button } from "../../../ui/Button";
import { Notice, Skeleton } from "../../../ui/primitives";
import { Sheet } from "../../../ui/Sheet";
import { Text } from "../../../ui/Text";

/** Disconnect a shop, confirmed first, with exactly what it does (the web's words). Owner only. */
export default function Disconnect() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const screen = useScreen<MarketplacesResponse>("marketplaces");
  const action = useAction();
  const [error, setError] = useState<string | null>(null);
  const a = screen.status === "ready" ? screen.data.accounts.find((x) => x.id === id) : undefined;
  const l = a?.channelName ?? "this marketplace";
  return (
    <Sheet title={`Disconnect ${l}?`}>
      {screen.status === "loading" ? <Skeleton height={180} /> : null}
      {screen.status === "ready" && !a ? <Notice>That marketplace isn't connected any more.</Notice> : null}
      {a ? (
        <>
          <Text variant="small" tone="ink2">
            {a.name}
          </Text>
          <View style={styles.list}>
            {[
              `Your listings stay live on ${l}. Nothing is ended or deleted there.`,
              `Mastore stops updating them. A sale elsewhere will not lower stock on ${l}, and a sale on ${l} will not lower stock elsewhere.`,
              `Anything still waiting to publish to ${l} is cancelled, and its imported listings you haven't checked leave the import check.`,
              `Removing a product in Mastore will no longer end it on ${l}: end those listings on ${l} itself.`,
              `Mastore forgets its sign-in to this ${l} account, and its connection problems close.`,
              "Connect the same account again any time to pick up where you left off.",
            ].map((t) => (
              <Text key={t}>• {t}</Text>
            ))}
          </View>
          {error ? <Notice kind="error">{error}</Notice> : null}
          <Button
            tone="danger"
            label={`Disconnect ${l}`}
            busy={action.busy}
            onPress={async () => {
              setError(null);
              const r = await action.run(`marketplaces/${id}/disconnect`, { confirm: true });
              if (!r.ok) {
                setError(r.error);
                return;
              }
              setFlash("marketplaces", { kind: "ok", text: r.notice });
              router.back();
            }}
          />
          <Button tone="plain" label="Keep it connected" onPress={() => router.back()} />
        </>
      ) : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({ list: { gap: space.s } });
