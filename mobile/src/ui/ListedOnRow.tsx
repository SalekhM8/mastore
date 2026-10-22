import type { ListedOn } from "@contract/app-v1";
import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Linking, StyleSheet, View } from "react-native";
import { useAction } from "../lib/action";
import { setFlash, useFlash } from "../lib/flash";
import { pounds } from "../lib/format";
import { colour, radius, space } from "../theme/tokens";
import { Badge, ChannelChip } from "./Badge";
import { Button } from "./Button";
import { IconAlert, IconExternal, IconSync } from "./icons";
import { Notice } from "./primitives";
import { Text } from "./Text";

/**
 * One marketplace under "Listed on", with everything the web's row shows and offers: status, price,
 * what it shows and why (hold-back), the marketplace's own problem or wait, Try again, Start syncing,
 * its own price or title, Use the product's, and End on.
 */
export function ListedOnRow({
  productId,
  l,
  onChanged,
}: {
  productId: string;
  l: ListedOn;
  /** Reload the product after an action. */
  onChanged: () => void;
}) {
  const action = useAction();
  const [running, setRunning] = useState<string | null>(null);
  // What the last action here did, shown in this row where the seller tapped (sheets set it too).
  const [flash, clearFlash] = useFlash(`listing:${l.id}`);
  const base = `products/${productId}/listings/${l.id}`;
  const run = async (what: string, path: string, body?: unknown) => {
    setRunning(what);
    const r = await action.run(`${base}/${path}`, body);
    setRunning(null);
    setFlash(`listing:${l.id}`, r.ok ? { kind: "ok", text: r.notice } : { kind: "error", text: r.error });
    onChanged();
  };
  // As the web: "Publishing to …" is only true while it is; once the marketplace answers, the row says what happened.
  const was = useRef(l.status);
  useEffect(() => {
    if (was.current === "pending" && l.status !== "pending") clearFlash();
    was.current = l.status;
  }, [l.status, clearFlash]);
  useEffect(() => clearFlash, [clearFlash]);

  return (
    <View style={styles.row}>
      {flash ? <Notice kind={flash.kind}>{flash.text}</Notice> : null}
      <View style={styles.head}>
        <ChannelChip channel={l.channel} name={l.channelName} />
        <Badge label={l.badge.label} tone={l.badge.tone} />
      </View>
      <Text variant="small" tone="ink2">
        {[l.accountName, pounds(l.priceMinor), l.shows !== null ? `Shows ${l.shows}` : null]
          .filter(Boolean)
          .join(" · ")}
      </Text>
      {l.holdBack ? (
        <View style={styles.hold}>
          <Text variant="small" tone="ink2" style={styles.flex}>
            {l.holdBack}
          </Text>
          <Button tone="plain" label="Change hold-back" onPress={() => router.push(`/shop-settings/${l.accountId}`)} />
        </View>
      ) : null}
      {l.ownTitle ? (
        <Text variant="small" tone="ink2">
          Title here: {l.ownTitle}
        </Text>
      ) : null}

      {l.failure ? (
        <View style={styles.block}>
          <View style={styles.line}>
            <IconAlert size={18} color={colour.badInk} />
            <Text variant="small" tone="badInk" style={styles.flex}>
              {l.failure}
            </Text>
          </View>
          {l.canRetry ? (
            <Button
              tone="secondary"
              label="Try again"
              busy={running === "retry"}
              disabled={running !== null}
              onPress={() => void run("retry", "retry")}
            />
          ) : null}
        </View>
      ) : null}

      {l.notSynced ? (
        <View style={styles.block}>
          <Text variant="small" tone="ink2">
            {l.notSynced}
          </Text>
          <Button
            tone="secondary"
            label="Start syncing"
            busy={running === "sync"}
            disabled={running !== null}
            onPress={() => void run("sync", "start-syncing")}
          />
        </View>
      ) : null}

      {l.problem ? (
        <View style={styles.problem}>
          <View style={styles.line}>
            <IconAlert size={18} color={colour.warnInk} />
            <Text variant="small" style={styles.flex}>
              {l.problem.message}
            </Text>
          </View>
          {l.problem.action ? (
            <Button
              label={l.problem.action.label}
              icon={<IconExternal size={18} color={colour.white} />}
              accessibilityHint={`Opens ${l.channelName} in your browser`}
              onPress={() => {
                if (l.problem?.action) void Linking.openURL(l.problem.action.url);
              }}
            />
          ) : null}
          <Text variant="small" tone="ink2">
            Mastore checks {l.channelName} every 2 minutes and updates this page by itself.
          </Text>
        </View>
      ) : null}
      {l.waiting ? (
        <View style={styles.line}>
          <IconSync size={18} color={colour.orange600} />
          <Text variant="small" tone="ink2" style={styles.flex}>
            {l.waiting}
          </Text>
        </View>
      ) : null}

      {l.managed ? (
        l.own.length ? (
          <View style={styles.block}>
            {l.own.map((field) => (
              <View key={field} style={styles.own}>
                <Text variant="small" tone="ink2">
                  Keeps its own {field}
                </Text>
                <Button
                  tone="tertiary"
                  label={`Use the product's ${field}`}
                  busy={running === `follow-${field}`}
                  disabled={running !== null}
                  onPress={() => void run(`follow-${field}`, "follow", { field })}
                />
              </View>
            ))}
          </View>
        ) : (
          <Text variant="small" tone="ink2">
            Follows this product
          </Text>
        )
      ) : null}

      {l.canChangeOwn || l.canEnd ? (
        <View style={styles.block}>
          {l.canChangeOwn ? (
            <Button
              tone="secondary"
              label={`Change ${l.titleFixed ? "price" : "price or title"} on ${l.channelName} only`}
              disabled={running !== null}
              onPress={() => router.push(`/own/${productId}?listing=${l.id}`)}
            />
          ) : null}
          {l.canEnd ? (
            <Button
              tone="plain"
              label={`End on ${l.channelName}`}
              disabled={running !== null}
              onPress={() => router.push(`/end/${productId}?listing=${l.id}`)}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { gap: space.s, paddingVertical: space.l },
  head: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.s },
  block: { gap: space.s, marginTop: space.xs },
  line: { flexDirection: "row", gap: space.s, alignItems: "flex-start" },
  flex: { flex: 1 },
  problem: { backgroundColor: colour.warnTint, borderRadius: radius.field, padding: space.m, gap: space.s },
  own: { gap: space.xs },
  hold: { gap: 0 },
});
