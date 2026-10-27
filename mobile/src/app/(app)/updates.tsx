import type { UpdatesResponse } from "@contract/app-v1";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useAction } from "../../lib/action";
import { useScreen } from "../../lib/useScreen";
import { colour, space } from "../../theme/tokens";
import { Back } from "../../ui/Back";
import { Badge } from "../../ui/Badge";
import { Button } from "../../ui/Button";
import { MarketplaceTrouble } from "../../ui/MarketplaceTrouble";
import { Card, Notice, Screen, Skeleton } from "../../ui/primitives";
import { Text } from "../../ui/Text";

/** Updates: the web's /app/sync. Problems, stopped updates with Retry, and recent updates. */
export default function Updates() {
  const screen = useScreen<UpdatesResponse>("updates");
  // From a Home card: the section it counts comes first.
  const { section } = useLocalSearchParams<{ section?: string }>();
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const done = async (r: { ok: true; notice: string } | { ok: false; error: string }) => {
    setMessage(r.ok ? { kind: "ok", text: r.notice } : { kind: "error", text: r.error });
    await screen.reload();
  };
  return (
    <Screen
      refreshing={screen.status === "ready" && screen.refreshing}
      onRefresh={
        screen.status === "ready"
          ? () => {
              setMessage(null);
              void screen.refresh();
            }
          : undefined
      }
    >
      <Back label="Back" fallback="/orders" />
      <Text variant="largeTitle" accessibilityRole="header">
        Updates
      </Text>
      <Text tone="ink2">Every change Mastore sends to your marketplaces, and anything that needs you.</Text>
      <Button tone="tertiary" label="See all activity" onPress={() => router.push("/activity")} />
      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
      {screen.status === "loading" ? (
        <>
          <Skeleton height={120} />
          <Skeleton height={120} />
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
          {screen.data.trouble?.length ? <MarketplaceTrouble trouble={screen.data.trouble} /> : null}
          {order(section).map((key) => {
            if (key === "problems")
              return (
                <Section key={key} title="Problems">
                  {screen.data.problems.length === 0 ? (
                    <Empty text="No problems. Mastore tells you here if something needs you." />
                  ) : (
                    screen.data.problems.map((p) => <Problem key={p.id} p={p} onDone={done} />)
                  )}
                </Section>
              );
            if (key === "stopped")
              return (
                <Section key={key} title="Stopped updates">
                  {screen.data.stopped.length === 0 ? (
                    <Empty text="Nothing stopped. Every update either went through or is still being sent." />
                  ) : (
                    screen.data.stopped.map((j) => <Stopped key={j.id} j={j} onDone={done} />)
                  )}
                </Section>
              );
            return (
              <Section key={key} title="Recent updates">
                {screen.data.recent.length === 0 ? (
                  <Empty text="No updates yet. Mastore sends one to a marketplace whenever stock, a price or a listing changes, and each shows here." />
                ) : (
                  <Card style={styles.list}>
                    {screen.data.recent.map((j, i) => (
                      <View key={j.id} style={[styles.row, i > 0 ? styles.divider : null]}>
                        <View style={styles.between}>
                          <Text variant="small" tone="ink3">
                            {j.when} · {j.channelName}
                          </Text>
                          <Badge label={j.status.label} tone={j.status.tone} />
                        </View>
                        <Text numberOfLines={2}>{j.listing}</Text>
                        <Text variant="small" tone="ink2">
                          {j.change}
                        </Text>
                        {j.detail ? (
                          <Text variant="small" tone={j.failed ? "badInk" : "ink2"}>
                            {j.detail}
                          </Text>
                        ) : null}
                      </View>
                    ))}
                  </Card>
                )}
              </Section>
            );
          })}
        </>
      ) : null}
    </Screen>
  );
}

const SECTIONS = ["problems", "stopped", "recent"] as const;

/** The three sections, the one asked for first. */
function order(first: string | undefined): readonly (typeof SECTIONS)[number][] {
  const pick = SECTIONS.find((k) => k === first);
  return pick ? [pick, ...SECTIONS.filter((k) => k !== pick)] : SECTIONS;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={styles.section}>
      <Text variant="title" accessibilityRole="header">
        {title}
      </Text>
      {children}
    </View>
  );
}

function Empty({ text }: { text: string }) {
  return (
    <Card>
      <Text tone="ink2">{text}</Text>
    </Card>
  );
}

type Result = { ok: true; notice: string } | { ok: false; error: string };

/** Runs an action and stays busy until the list has reloaded, so a second tap can't run it again. */
function useRun(onDone: (r: Result) => Promise<void>) {
  const action = useAction();
  const [busy, setBusy] = useState(false);
  return {
    busy,
    run: async (path: string) => {
      setBusy(true);
      await onDone(await action.run(path));
      setBusy(false);
    },
  };
}

function Problem({ p, onDone }: { p: UpdatesResponse["problems"][number]; onDone: (r: Result) => Promise<void> }) {
  const action = useRun(onDone);
  return (
    <Card>
      <Badge label={p.title} tone={p.severe ? "bad" : "warn"} />
      <Text variant="small" tone="ink3">
        {p.when}
        {p.repeats ? ` · ${p.repeats}` : ""}
      </Text>
      <Text tone="ink2">{p.body}</Text>
      {p.note ? (
        <Text variant="small" tone="ink2">
          {p.note}
        </Text>
      ) : null}
      {p.open ? (
        <Button
          tone="secondary"
          label={p.open.label}
          onPress={() => {
            const o = p.open;
            if (o?.kind === "product") router.push(`/product/${o.productId}`);
            else if (o?.kind === "marketplaces") router.navigate("/marketplaces");
            else if (o?.kind === "importCheck") router.push("/import-check");
            else router.navigate("/products");
          }}
        />
      ) : null}
      {p.alternative ? (
        <Button
          tone="tertiary"
          label={p.alternative.label}
          onPress={() => router.push(`/disconnect/${p.alternative?.accountId}`)}
        />
      ) : null}
      {p.dismissible ? (
        <Button
          tone="tertiary"
          label="Dismiss"
          busy={action.busy}
          onPress={() => void action.run(`problems/${p.id}/dismiss`)}
        />
      ) : null}
    </Card>
  );
}

function Stopped({ j, onDone }: { j: UpdatesResponse["stopped"][number]; onDone: (r: Result) => Promise<void> }) {
  const action = useRun(onDone);
  return (
    <Card>
      <Text variant="small" tone="ink3">
        Stopped {j.when} · {j.channelName}
      </Text>
      <Text variant="bodyStrong">{j.listing}</Text>
      <Text variant="small" tone="ink2">
        {j.change}
      </Text>
      <Text variant="small" tone="badInk">
        {j.why}
      </Text>
      <View style={styles.actions}>
        <View style={styles.flex}>
          <Button label="Retry" busy={action.busy} onPress={() => void action.run(`updates/${j.id}/retry`)} />
        </View>
        {j.productId ? (
          <View style={styles.flex}>
            <Button tone="tertiary" label="Open the product" onPress={() => router.push(`/product/${j.productId}`)} />
          </View>
        ) : null}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  section: { gap: space.m, marginTop: space.s },
  list: { paddingVertical: 0, gap: 0 },
  row: { paddingVertical: space.m, gap: 2 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth * 2, borderTopColor: colour.line },
  between: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.s },
  actions: { flexDirection: "row", gap: space.s },
  flex: { flex: 1 },
});
