import type { ShopSettingField, ShopSettingsResponse } from "@contract/app-v1";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useAction } from "../../../lib/action";
import { setFlash } from "../../../lib/flash";
import { handoff } from "../../../lib/handoff";
import { useMe } from "../../../lib/session";
import { useScreen } from "../../../lib/useScreen";
import { colour, radius, space, TOUCH } from "../../../theme/tokens";
import { Back } from "../../../ui/Back";
import { Button } from "../../../ui/Button";
import { IconChevron } from "../../../ui/icons";
import { KeyboardDone } from "../../../ui/KeyboardDone";
import { Card, Field, Notice, Screen, Skeleton } from "../../../ui/primitives";
import { Text } from "../../../ui/Text";

/** Shop settings: the web's form for one shop (src/lib/shop-settings.ts), asked once and used on every product. */
export default function ShopSettings() {
  const { id, welcome } = useLocalSearchParams<{ id: string; welcome?: string }>();
  const me = useMe();
  const screen = useScreen<ShopSettingsResponse>(`marketplaces/${id}/settings`);
  const action = useAction();
  const [values, setValues] = useState<Record<string, string> | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (values === null && screen.status === "ready") {
      setValues(
        Object.fromEntries(screen.data.sections.flatMap((s) => s.fields.map((f) => [f.name, f.value] as const))),
      );
    }
  }, [screen, values]);
  const set = (name: string, v: string) => setValues((cur) => ({ ...(cur ?? {}), [name]: v }));

  return (
    <Screen>
      <Back label="Marketplaces" fallback="/marketplaces" />
      {screen.status === "ready" ? (
        <Text variant="small" tone="ink2">
          {screen.data.channelName} · {screen.data.name}
        </Text>
      ) : null}
      <Text variant="largeTitle" accessibilityRole="header">
        Shop settings
      </Text>
      <Text tone="ink2">
        Answered once for this shop. Every product you publish here uses them, so you never repeat them.
      </Text>
      {welcome === "1" && screen.status === "ready" ? (
        <Notice kind="ok">{`${screen.data.channelName} is connected. Two minutes here and every product is ready to publish.`}</Notice>
      ) : null}
      {error ? <Notice kind="error">{error}</Notice> : null}
      {screen.status === "loading" ? <Skeleton height={320} r={radius.card} /> : null}
      {screen.status === "error" ? <Notice kind="error">{screen.error.message}</Notice> : null}
      {screen.status === "ready" && values ? (
        <>
          {screen.data.sections.map((s, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a shop's sections are fixed
            <Card key={i}>
              {s.intro ? (
                <Text variant="small" tone="ink2">
                  {s.intro}
                </Text>
              ) : null}
              {s.fields.map((f) => (
                <SettingField key={f.name} f={f} value={values[f.name] ?? ""} onChange={(v) => set(f.name, v)} />
              ))}
              {s.outro ? (
                <Text variant="small" tone="ink2">
                  {s.outro}
                </Text>
              ) : null}
            </Card>
          ))}
          <KeyboardDone id="settings-done" />
          <Button
            label="Save"
            busy={action.busy}
            onPress={async () => {
              setError(null);
              const r = await action.run(`marketplaces/${id}/settings`, values);
              if (!r.ok) {
                setError(r.error);
                return;
              }
              setFlash("marketplaces", { kind: "ok", text: r.notice });
              router.back();
            }}
          />
          {screen.data.instantUpdates ? (
            <Card>
              <Text variant="bodyStrong">Instant updates from eBay</Text>
              <Text tone="ink2">{screen.data.instantUpdates}</Text>
              <Text variant="small" tone="ink3">
                {me.role === "owner"
                  ? "Turning them on or renewing them is done with eBay from this shop's settings on mastorehq.com."
                  : "Only the workspace owner can turn this on."}
              </Text>
            </Card>
          ) : null}
        </>
      ) : null}
    </Screen>
  );
}

function SettingField({ f, value, onChange }: { f: ShopSettingField; value: string; onChange: (v: string) => void }) {
  if (f.kind === "select") {
    const options = (f.options ?? []).filter(([v]) => v !== "");
    const shown = options.find(([v]) => v === value)?.[1];
    return (
      <View style={styles.gap}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${f.label}: ${shown ?? "not chosen"}`}
          onPress={() => {
            handoff.setChooser({
              title: f.label,
              options: options.map(([v, l]) => ({ value: v, label: l })),
              current: value,
              allowCustom: false,
              onChoose: onChange,
            });
            router.push("/choose");
          }}
          style={({ pressed }) => [
            styles.select,
            f.required && !value ? styles.missing : null,
            pressed ? styles.pressed : null,
          ]}
        >
          <View style={styles.flex}>
            <Text variant="small" tone={f.required && !value ? "badInk" : "ink2"}>
              {f.label}
            </Text>
            <Text tone={shown ? "ink" : "ink3"}>{shown ?? "Choose"}</Text>
          </View>
          <IconChevron size={18} color={colour.ink3} />
        </Pressable>
        {f.hint ? (
          <Text variant="small" tone="ink2">
            {f.hint}
          </Text>
        ) : null}
      </View>
    );
  }
  return (
    <View style={styles.gap}>
      <Field
        label={f.label}
        value={value}
        onChangeText={onChange}
        placeholder={f.placeholder}
        keyboardType={f.kind === "decimal" ? "numbers-and-punctuation" : f.kind === "number" ? "number-pad" : "default"}
        inputAccessoryViewID={f.kind === "number" ? "settings-done" : undefined}
        autoCapitalize={f.name === "ebay_postalCode" ? "characters" : "none"}
      />
      {f.hint ? (
        <Text variant="small" tone="ink2">
          {f.hint}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  gap: { gap: space.xs },
  flex: { flex: 1 },
  select: {
    minHeight: TOUCH,
    flexDirection: "row",
    alignItems: "center",
    gap: space.s,
    borderRadius: radius.field,
    borderWidth: 1,
    borderColor: colour.line,
    backgroundColor: colour.surface,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  missing: { borderColor: colour.bad },
  pressed: { backgroundColor: colour.sunk },
});
