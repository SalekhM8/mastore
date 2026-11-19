import type { MarketplaceAccount, MarketplacesResponse, PublishResponse } from "@contract/app-v1";
import { theOwner } from "@contract/app-v1";
import { router } from "expo-router";
import { useState } from "react";
import { Linking, Pressable, StyleSheet, Switch, View } from "react-native";
import { useAction } from "../../../lib/action";
import { ApiError, api } from "../../../lib/api";
import { type ConnectResult, connectMarketplace } from "../../../lib/connect";
import { setFlash, useFlash } from "../../../lib/flash";
import { handoff, type ShopAddressSpec } from "../../../lib/handoff";
import { useMe } from "../../../lib/session";
import { useScreen } from "../../../lib/useScreen";
import { colour, radius, space, TOUCH } from "../../../theme/tokens";
import { Badge, ChannelChip } from "../../../ui/Badge";
import { Button } from "../../../ui/Button";
import { IconAlert, IconArrowRight, IconExternal } from "../../../ui/icons";
import { Card, Notice, Screen, Skeleton } from "../../../ui/primitives";
import { Text } from "../../../ui/Text";

type Message = { kind: "ok" | "error"; text: string };

/** Marketplaces: the web's /app/channels for the phone. */
export default function Marketplaces() {
  const me = useMe();
  const screen = useScreen<MarketplacesResponse>("marketplaces");
  const [flash, clearFlash] = useFlash("marketplaces");
  const [connecting, setConnecting] = useState<string | null>(null);
  const show = (m: Message) => setFlash("marketplaces", m);

  // Connect or reconnect: the marketplace's own sign-in, then back here (a new shop opens its settings).
  // Shopify and WooCommerce ask for the store's address first, in a sheet that runs the sign-in itself.
  const connect = async (channel: string, shop?: Omit<ShopAddressSpec, "onConnected">) => {
    clearFlash();
    if (shop) {
      handoff.setShopAddress({ ...shop, onConnected: (r) => void connected(r) });
      router.push("/connect-shop");
      return;
    }
    setConnecting(channel);
    const r = await connectMarketplace(channel);
    setConnecting(null);
    await connected(r);
  };
  const connected = async (r: ConnectResult) => {
    // Whatever came back (even a dismissed browser after a sign-in that worked), show what is true now.
    if (r.kind === "cancelled") {
      await screen.reload();
      return;
    }
    if (r.kind === "error") {
      show({ kind: "error", text: r.message });
      return;
    }
    show({ kind: "ok", text: r.notice });
    await screen.reload();
    if (r.isNew) router.push(`/shop-settings/${r.accountId}?welcome=1`);
  };

  return (
    <Screen
      tabBar
      refreshing={screen.status === "ready" && screen.refreshing}
      onRefresh={
        screen.status === "ready"
          ? () => {
              clearFlash();
              void screen.refresh();
            }
          : undefined
      }
    >
      <Text variant="largeTitle" accessibilityRole="header">
        Marketplaces
      </Text>
      <Text tone="ink2">
        Listings you publish from Mastore stay in sync from the start. Listings that were already on a marketplace start
        syncing after a quick check. Switch a shop's sync off to pause it.
      </Text>
      {flash ? <Notice kind={flash.kind}>{flash.text}</Notice> : null}
      {screen.status === "loading" ? (
        <>
          <Skeleton height={260} r={radius.card} />
          <Skeleton height={260} r={radius.card} />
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
          {screen.data.importedToCheck > 0 ? <ImportCheckBanner n={screen.data.importedToCheck} /> : null}
          {screen.data.accounts.length === 0 ? (
            <Card>
              <Text variant="bodyStrong">No marketplaces connected</Text>
              <Text tone="ink2">
                {screen.data.isOwner
                  ? "Start with the marketplace you sell on most. Mastore imports your listings and asks you to check any that look like the same item before it keeps them in sync."
                  : `Only the workspace owner can connect a marketplace. Ask ${theOwner(me.ownerEmail)} to connect one; its listings and orders then show up here and across Mastore.`}
              </Text>
            </Card>
          ) : (
            screen.data.accounts.map((a) => (
              <Account
                key={a.id}
                a={a}
                isOwner={screen.data.isOwner}
                connecting={connecting === a.channel}
                onReconnect={() =>
                  void connect(
                    a.channel,
                    a.shopAddress
                      ? {
                          channel: a.channel,
                          channelName: a.channelName,
                          ask: a.shopAddress,
                          value: a.shopAddress.value,
                        }
                      : undefined,
                  )
                }
                onDone={async (m) => {
                  show(m);
                  await screen.reload();
                }}
              />
            ))
          )}
          <Text variant="title" accessibilityRole="header" style={styles.top}>
            Add a marketplace
          </Text>
          {screen.data.isOwner ? (
            <Card style={styles.list}>
              {screen.data.connect.map((c, i) => (
                <View key={c.channel} style={[styles.connectRow, i > 0 ? styles.rowDivider : null]}>
                  <ChannelChip channel={c.channel} name={c.channelName} />
                  {c.available ? (
                    <Button
                      tone="secondary"
                      label="Connect"
                      busy={connecting === c.channel}
                      disabled={connecting !== null}
                      accessibilityHint={`Opens ${c.channelName}'s sign-in`}
                      onPress={() =>
                        void connect(
                          c.channel,
                          c.shopAddress
                            ? { channel: c.channel, channelName: c.channelName, ask: c.shopAddress, value: "" }
                            : undefined,
                        )
                      }
                    />
                  ) : (
                    <Text variant="small" tone="ink3">
                      Coming soon
                    </Text>
                  )}
                </View>
              ))}
            </Card>
          ) : (
            <Card>
              <Text tone="ink2">Only the workspace owner can connect a marketplace.</Text>
            </Card>
          )}
        </>
      ) : null}
    </Screen>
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
      <View style={styles.row}>
        <Text variant="bodyStrong">Check imported listings</Text>
        <IconArrowRight size={18} color={colour.orange600} />
      </View>
    </Pressable>
  );
}

function Account({
  a,
  isOwner,
  connecting,
  onReconnect,
  onDone,
}: {
  a: MarketplaceAccount;
  isOwner: boolean;
  connecting: boolean;
  onReconnect: () => void;
  onDone: (m: Message) => Promise<void>;
}) {
  const me = useMe();
  const action = useAction();
  const [running, setRunning] = useState<"import" | "check" | "sync" | null>(null);
  const run = async (what: "import" | "check" | "sync", fn: () => Promise<Message>) => {
    setRunning(what);
    await onDone(await fn());
    setRunning(null);
  };
  return (
    <Card>
      <View style={styles.head}>
        <ChannelChip channel={a.channel} name={a.channelName} />
        <Badge label={a.status.label} tone={a.status.tone} />
      </View>
      <Text variant="bodyStrong">{a.name}</Text>

      {a.reconnect ? (
        isOwner ? (
          <Button label={`Reconnect ${a.channelName}`} busy={connecting} onPress={onReconnect} />
        ) : (
          <Text variant="small" tone="ink2">
            Ask {theOwner(me.ownerEmail)} to reconnect it.
          </Text>
        )
      ) : null}
      {a.problems.map((p) => (
        <View key={p} style={styles.line}>
          <IconAlert size={18} color={colour.warnInk} />
          <Text variant="small" style={styles.flex}>
            {p}
          </Text>
        </View>
      ))}
      {a.readiness.length ? (
        <View style={styles.ready}>
          <Text variant="smallStrong">Before your first listing, {a.channelName} needs:</Text>
          {a.readiness.map((r) => (
            <View key={r.label} style={styles.gap}>
              <Text variant="small" tone="ink2">
                <Text variant="smallStrong">{r.label}.</Text> {r.message ?? ""}
              </Text>
              {r.action ? (
                <Button
                  tone="tertiary"
                  label={r.action.label}
                  icon={<IconExternal size={18} color={colour.ink} />}
                  accessibilityHint={`Opens ${a.channelName} in your browser`}
                  onPress={() => {
                    if (r.action) void Linking.openURL(r.action.url);
                  }}
                />
              ) : null}
            </View>
          ))}
          <Text variant="small" tone="ink3">
            Done it? Press Check this shop now.
          </Text>
        </View>
      ) : null}
      {a.health ? (
        <Text variant="small" tone="ink3">
          {a.health}
        </Text>
      ) : null}

      <View style={styles.divider} />
      <Text variant="small" tone="ink2">
        {a.importText}
      </Text>
      <Button
        tone="tertiary"
        label={a.importedBefore ? "Import again" : "Import listings"}
        busy={running === "import"}
        disabled={running !== null}
        onPress={() =>
          void run("import", async () => {
            const r = await action.run(`marketplaces/${a.id}/import`);
            return r.ok ? { kind: "ok", text: r.notice } : { kind: "error", text: r.error };
          })
        }
      />

      <View style={styles.divider} />
      <View style={styles.syncRow}>
        <View style={styles.flex}>
          <Text variant="bodyStrong">{a.syncOn ? "Sync on" : "Sync off"}</Text>
          {isOwner ? null : (
            <Text variant="small" tone="ink3">
              Only the owner can change this.
            </Text>
          )}
        </View>
        <Switch
          value={a.syncOn}
          disabled={!isOwner || running !== null}
          accessibilityLabel={`Sync with ${a.channelName}`}
          trackColor={{ true: colour.orange600, false: colour.lineStrong }}
          thumbColor={colour.white}
          ios_backgroundColor={colour.lineStrong}
          onValueChange={(enabled) =>
            void run("sync", async () => {
              const r = await action.run(`marketplaces/${a.id}/sync`, { enabled });
              return r.ok ? { kind: "ok", text: `${a.channelName}: ${r.notice}` } : { kind: "error", text: r.error };
            })
          }
        />
      </View>

      <View style={styles.divider} />
      <Text variant="small" tone="ink2">
        Orders last checked: {a.ordersChecked}
      </Text>
      <Text variant="small" tone="ink2">
        Last update sent: {a.lastSent}
      </Text>
      <Button
        tone="tertiary"
        label="Check this shop now"
        busy={running === "check"}
        disabled={running !== null}
        onPress={() =>
          void run("check", async () => {
            try {
              const r = await api<Omit<PublishResponse, "sent">>(`marketplaces/${a.id}/check`, {
                method: "POST",
                body: {},
              });
              return { kind: r.ok ? "ok" : "error", text: r.notice };
            } catch (e) {
              return { kind: "error", text: e instanceof ApiError ? e.message : "Mastore couldn't check it just now." };
            }
          })
        }
      />

      <View style={styles.links}>
        <Button tone="plain" label="Shop settings" onPress={() => router.push(`/shop-settings/${a.id}`)} />
        {isOwner ? <Button tone="plain" label="Disconnect" onPress={() => router.push(`/disconnect/${a.id}`)} /> : null}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  top: { marginTop: space.s },
  flex: { flex: 1 },
  gap: { gap: space.xs },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.s },
  line: { flexDirection: "row", gap: space.s, alignItems: "flex-start" },
  row: { flexDirection: "row", alignItems: "center", gap: space.xs },
  ready: { backgroundColor: colour.warnTint, borderRadius: radius.field, padding: space.m, gap: space.s },
  divider: { height: StyleSheet.hairlineWidth * 2, backgroundColor: colour.line },
  rowDivider: { borderTopWidth: StyleSheet.hairlineWidth * 2, borderTopColor: colour.line },
  syncRow: { flexDirection: "row", alignItems: "center", gap: space.m, minHeight: TOUCH },
  links: { flexDirection: "row", justifyContent: "space-between" },
  list: { paddingVertical: 0, gap: 0 },
  connectRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: space.m },
  banner: { backgroundColor: colour.orange100, borderRadius: radius.field, padding: space.l, gap: space.s },
  bannerPressed: { backgroundColor: colour.orange200 },
});
