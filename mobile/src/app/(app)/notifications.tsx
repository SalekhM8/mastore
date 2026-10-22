import type { NotificationSettings } from "@contract/app-v1";
import { router } from "expo-router";
import { useEffect, useState } from "react";
import { Linking, Pressable, StyleSheet, Switch, View } from "react-native";
import { useAction } from "../../lib/action";
import { handoff } from "../../lib/handoff";
import { type PushState, pushState, turnOnPush } from "../../lib/notifications";
import { useScreen } from "../../lib/useScreen";
import { colour, radius, space, TOUCH } from "../../theme/tokens";
import { Back } from "../../ui/Back";
import { Button } from "../../ui/Button";
import { IconChevron } from "../../ui/icons";
import { Card, Notice, Screen, Skeleton } from "../../ui/primitives";
import { Text } from "../../ui/Text";

const hourLabel = (h: number) => `${String(h).padStart(2, "0")}:00`;

/** More › Notifications: this phone's permission, each kind, and quiet hours (UK time). */
export default function Notifications() {
  const screen = useScreen<NotificationSettings>("notifications");
  const action = useAction();
  const [phone, setPhone] = useState<PushState | null>(null);
  const [s, setS] = useState<NotificationSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void pushState().then(setPhone);
  }, []);
  useEffect(() => {
    if (screen.status === "ready" && s === null) setS(screen.data);
  }, [screen, s]);

  // Each change is saved as it is made; on a failure the screen shows what is really saved.
  const save = async (next: NotificationSettings) => {
    const before = s;
    setS(next);
    setError(null);
    const r = await action.run("notifications", {
      off: next.kinds.filter((k) => !k.on).map((k) => k.kind),
      quiet: next.quiet,
      quietStart: next.quietStart,
      quietEnd: next.quietEnd,
    });
    if (!r.ok) {
      setS(before);
      setError(r.error);
    }
  };
  const pickHour = (title: string, current: number, set: (h: number) => void) => {
    handoff.setChooser({
      title,
      options: Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: hourLabel(h) })),
      current: String(current),
      allowCustom: false,
      onChoose: (v) => set(Number(v)),
    });
    router.push("/choose");
  };

  return (
    <Screen>
      <Back label="More" fallback="/more" />
      <Text variant="largeTitle" accessibilityRole="header">
        Notifications
      </Text>
      {phone === "unsupported" ? (
        <Notice>This phone can't get Mastore's notifications.</Notice>
      ) : phone === "denied" ? (
        <Card>
          <Text tone="ink2">Notifications are off for Mastore in your phone's settings.</Text>
          <Button tone="secondary" label="Open Settings" onPress={() => void Linking.openSettings()} />
        </Card>
      ) : phone === "off" ? (
        <Card>
          <Text tone="ink2">This phone isn't getting Mastore's notifications yet.</Text>
          <Button tone="secondary" label="Turn on for this phone" onPress={async () => setPhone(await turnOnPush())} />
        </Card>
      ) : null}
      {error ? <Notice kind="error">{error}</Notice> : null}
      {screen.status === "loading" ? <Skeleton height={300} r={radius.card} /> : null}
      {screen.status === "error" ? <Notice kind="error">{screen.error.message}</Notice> : null}
      {screen.status === "ready" && screen.error ? (
        <Notice kind={screen.error.code === "offline" ? "info" : "error"}>{screen.error.message}</Notice>
      ) : null}
      {s ? (
        <>
          <Card style={styles.list}>
            {s.kinds.map((k, i) => (
              <View key={k.kind} style={[styles.row, i > 0 ? styles.divider : null]}>
                <View style={styles.flex}>
                  <Text variant="bodyStrong">{k.title}</Text>
                  <Text variant="small" tone="ink2">
                    {k.hint}
                  </Text>
                </View>
                <Switch
                  value={k.on}
                  accessibilityLabel={k.title}
                  trackColor={{ true: colour.orange600, false: colour.lineStrong }}
                  thumbColor={colour.white}
                  ios_backgroundColor={colour.lineStrong}
                  onValueChange={(on) =>
                    void save({ ...s, kinds: s.kinds.map((x) => (x.kind === k.kind ? { ...x, on } : x)) })
                  }
                />
              </View>
            ))}
          </Card>
          <Card>
            <View style={styles.row}>
              <View style={styles.flex}>
                <Text variant="bodyStrong">Quiet hours</Text>
                <Text variant="small" tone="ink2">
                  UK time. Selling the same item twice and a marketplace disconnecting still come through.
                </Text>
              </View>
              <Switch
                value={s.quiet}
                accessibilityLabel="Quiet hours"
                trackColor={{ true: colour.orange600, false: colour.lineStrong }}
                thumbColor={colour.white}
                ios_backgroundColor={colour.lineStrong}
                onValueChange={(quiet) => void save({ ...s, quiet })}
              />
            </View>
            {s.quiet && s.quietStart === s.quietEnd ? (
              <Text variant="small" tone="ink2">
                Starting and ending at the same time means no quiet hours.
              </Text>
            ) : null}
            {s.quiet ? (
              <View style={styles.hours}>
                <HourButton
                  label="From"
                  value={s.quietStart}
                  onPress={() => pickHour("Quiet from", s.quietStart, (h) => void save({ ...s, quietStart: h }))}
                />
                <HourButton
                  label="Until"
                  value={s.quietEnd}
                  onPress={() => pickHour("Quiet until", s.quietEnd, (h) => void save({ ...s, quietEnd: h }))}
                />
              </View>
            ) : null}
          </Card>
        </>
      ) : null}
    </Screen>
  );
}

function HourButton({ label, value, onPress }: { label: string; value: number; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label} ${hourLabel(value)}`}
      onPress={onPress}
      style={({ pressed }) => [styles.hour, pressed ? styles.pressed : null]}
    >
      <View style={styles.flex}>
        <Text variant="small" tone="ink2">
          {label}
        </Text>
        <Text variant="bodyStrong">{hourLabel(value)}</Text>
      </View>
      <IconChevron size={18} color={colour.ink3} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  list: { paddingVertical: 0, gap: 0 },
  row: { flexDirection: "row", alignItems: "center", gap: space.m, minHeight: TOUCH, paddingVertical: space.m },
  divider: { borderTopWidth: StyleSheet.hairlineWidth * 2, borderTopColor: colour.line },
  hours: { flexDirection: "row", gap: space.s },
  hour: {
    flex: 1,
    minHeight: TOUCH,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: radius.field,
    borderWidth: 1,
    borderColor: colour.line,
    backgroundColor: colour.surface,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  pressed: { backgroundColor: colour.sunk },
});
