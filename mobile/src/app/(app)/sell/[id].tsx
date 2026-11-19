import type {
  PublishRequest,
  PublishResponse,
  SellOnAnswers,
  SellOnPlan,
  SellOnRequirement,
  SellOnResponse,
} from "@contract/app-v1";
import { theOwner } from "@contract/app-v1";
import { SOURCE_LABEL } from "@domain/listings/sell-on";
import * as Haptics from "expo-haptics";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { BackHandler, Linking, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ApiError, api } from "../../../lib/api";
import { setFlash } from "../../../lib/flash";
import { pounds } from "../../../lib/format";
import { handoff } from "../../../lib/handoff";
import { useMe } from "../../../lib/session";
import { useScreen } from "../../../lib/useScreen";
import { colour, radius, space, TOUCH, type } from "../../../theme/tokens";
import { Badge } from "../../../ui/Badge";
import { Button } from "../../../ui/Button";
import { IconAlert, IconCheck, IconChevron, IconClose, IconExternal } from "../../../ui/icons";
import { Card, Notice, Skeleton } from "../../../ui/primitives";
import { Text } from "../../../ui/Text";

type Answers = Record<string, SellOnAnswers>;

/**
 * Sell on: every connected shop for this product, as the web's section. Mastore picks each shop's
 * category and fills its details from the product; every ready shop starts ticked; the seller fixes
 * what is flagged, unticks where they don't want to sell, and publishes once.
 */
export default function SellOn() {
  const me = useMe();
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const screen = useScreen<SellOnResponse>(`products/${id}/sell-on`);
  const [ticked, setTicked] = useState<Set<string> | null>(null);
  const [answers, setAnswers] = useState<Answers>({});
  const [busy, setBusy] = useState<PublishRequest["intent"] | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const plans = screen.status === "ready" ? screen.data.plans : [];

  // Every ready shop starts ticked, once; after that the seller's ticks stand across re-plans.
  useEffect(() => {
    if (ticked === null && screen.status === "ready") {
      setTicked(new Set(screen.data.plans.filter((p) => p.selectable && p.ready).map((p) => p.accountId)));
    }
  }, [screen, ticked]);

  const send = async (intent: PublishRequest["intent"], extra?: Answers) => {
    setBusy(intent);
    setMessage(null);
    const all = { ...answers, ...(extra ?? {}) };
    const selectable = new Set(plans.filter((p) => p.selectable).map((p) => p.accountId));
    const body: PublishRequest = {
      intent,
      publish: [...(ticked ?? [])].filter((a) => selectable.has(a)),
      answers: all,
    };
    try {
      const r = await api<PublishResponse>(`products/${id}/publish`, { method: "POST", body });
      // What was sent is saved now: the plan comes back with it as "Your answers". Anything typed
      // while it was on its way stays.
      setAnswers((cur) => {
        const left = { ...cur };
        for (const k of Object.keys(all)) if (JSON.stringify(cur[k]) === JSON.stringify(all[k])) delete left[k];
        return left;
      });
      if (intent === "publish" && r.ok && r.sent > 0) {
        if (Platform.OS !== "web") void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        setFlash(`listedOn:${id}`, { kind: "ok", text: r.notice });
        router.back();
        return;
      }
      if (intent !== "replan") setMessage({ kind: r.ok ? "ok" : "error", text: r.notice });
      await screen.reload();
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Mastore couldn't do that just now." });
    } finally {
      setBusy(null);
    }
  };

  const count = plans.filter((p) => p.selectable && ticked?.has(p.accountId)).length;
  // Android's back with answers not yet saved: the first press says so, the second leaves.
  const unsaved = Object.keys(answers).length > 0;
  const warned = useRef(false);
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        if (!unsaved || warned.current) return false;
        warned.current = true;
        setMessage({
          kind: "error",
          text: "Your answers aren't saved. Tap Save, or press back again to leave without them.",
        });
        return true;
      });
      return () => sub.remove();
    }, [unsaved]),
  );
  return (
    <View style={styles.fill}>
      <ScrollView
        contentContainerStyle={[styles.body, { paddingBottom: 140 + insets.bottom }]}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        keyboardDismissMode="interactive"
      >
        <View style={styles.titleRow}>
          <Text variant="largeTitle" accessibilityRole="header" style={styles.flex}>
            Sell on
          </Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={() => router.back()} hitSlop={10}>
            <IconClose size={24} color={colour.ink2} />
          </Pressable>
        </View>
        <Text tone="ink2">
          Mastore picks each marketplace's category and fills its details from this product. Every ready marketplace is
          ticked. Fix anything flagged, untick where you don't want to sell, publish once.
        </Text>
        {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
        {screen.status === "loading" ? (
          <View style={styles.loading} accessibilityLabel="Checking what each marketplace needs" accessible>
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} height={88} r={radius.card} />
            ))}
            <Text variant="small" tone="ink3">
              Checking what each marketplace needs…
            </Text>
          </View>
        ) : null}
        {screen.status === "error" ? (
          <>
            <Notice kind="error">{screen.error.message}</Notice>
            <Button label="Try again" onPress={() => void screen.refresh()} />
          </>
        ) : null}
        {screen.status === "ready" && plans.length === 0 ? (
          <Card>
            <Text>No marketplaces connected yet.</Text>
            <Text tone="ink2">
              {screen.data.isOwner
                ? "Connect one under Marketplaces."
                : `Ask ${theOwner(me.ownerEmail)} to connect one.`}
            </Text>
            {screen.data.isOwner ? (
              <Button tone="secondary" label="Go to Marketplaces" onPress={() => router.navigate("/marketplaces")} />
            ) : null}
          </Card>
        ) : null}
        {screen.status === "ready" && screen.error ? <Notice kind="error">{screen.error.message}</Notice> : null}
        {plans.map((p) => (
          <ShopRow
            key={p.accountId}
            p={p}
            ticked={!!ticked?.has(p.accountId)}
            onTick={(on) =>
              setTicked((t) => {
                const n = new Set(t ?? []);
                if (on) n.add(p.accountId);
                else n.delete(p.accountId);
                return n;
              })
            }
            answers={answers[p.accountId]}
            onAnswer={(name, value) =>
              setAnswers((a) => ({
                ...a,
                [p.accountId]: { ...a[p.accountId], values: { ...(a[p.accountId]?.values ?? {}), [name]: value } },
              }))
            }
            onCategory={(category) =>
              // A new category changes what the marketplace asks: save it and re-plan straight away, as the web.
              void send("replan", {
                [p.accountId]: { ...answers[p.accountId], values: answers[p.accountId]?.values ?? {}, category },
              })
            }
            replanning={busy === "replan"}
          />
        ))}
      </ScrollView>
      {plans.length ? (
        <View style={[styles.dock, { paddingBottom: insets.bottom + space.m }]}>
          <View style={styles.dockRow}>
            <View style={styles.dockSave}>
              <Button
                tone="tertiary"
                label="Save"
                busy={busy === "save"}
                disabled={busy !== null}
                onPress={() => void send("save")}
              />
            </View>
            <View style={styles.flex}>
              <Button
                label={count ? `Publish to ${count} marketplace${count === 1 ? "" : "s"}` : "Tick a marketplace"}
                busy={busy === "publish"}
                disabled={busy !== null || count === 0}
                onPress={() => void send("publish")}
              />
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}

function ShopRow({
  p,
  ticked,
  onTick,
  answers,
  onAnswer,
  onCategory,
  replanning,
}: {
  p: SellOnPlan;
  ticked: boolean;
  onTick: (on: boolean) => void;
  answers: SellOnAnswers | undefined;
  onAnswer: (name: string, value: string) => void;
  onCategory: (c: { id: string; name: string }) => void;
  replanning: boolean;
}) {
  const [showAll, setShowAll] = useState(false);
  const value = (name: string) => answers?.values[name] ?? p.values[name] ?? "";
  const missing = p.requirements.filter((r) => p.missing.includes(r.name));
  const filled = p.requirements.filter((r) => p.values[r.name] && !p.missing.includes(r.name));
  return (
    <Card>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: p.selectable && ticked, disabled: !p.selectable }}
        accessibilityLabel={`Publish to ${p.label}, ${p.accountName}. ${p.badge.label}.`}
        disabled={!p.selectable}
        onPress={() => onTick(!ticked)}
        style={styles.head}
      >
        {p.selectable ? (
          <View style={[styles.box, ticked ? styles.boxOn : null]}>
            {ticked ? <IconCheck size={16} color={colour.white} /> : null}
          </View>
        ) : null}
        <View style={styles.flex}>
          <Text variant="bodyStrong">{p.label}</Text>
          <Text variant="small" tone="ink2">
            {p.accountName} · {pounds(p.priceMinor)}
            {p.priceRule !== "Same as your product price" ? ` (${p.priceRule})` : ""}
          </Text>
        </View>
        <Badge label={p.badge.label} tone={p.badge.tone} />
      </Pressable>
      {p.listingError ? (
        <Text variant="small" tone="badInk">
          {p.listingError}
        </Text>
      ) : null}
      {!p.done && p.blocker ? (
        <View style={styles.problem}>
          <View style={styles.line}>
            <IconAlert size={18} color={colour.warnInk} />
            <Text variant="small" style={styles.flex}>
              {p.blocker.message}
            </Text>
          </View>
          {p.blocker.action ? (
            <Button
              label={p.blocker.action.label}
              icon={<IconExternal size={18} color={colour.white} />}
              accessibilityHint={`Opens ${p.label} in your browser`}
              onPress={() => {
                if (p.blocker?.action) void Linking.openURL(p.blocker.action.url);
              }}
            />
          ) : null}
        </View>
      ) : null}
      {p.note ? (
        <Text variant="small" tone="ink2">
          {p.note}
        </Text>
      ) : null}
      {!p.done && !p.note ? (
        <>
          {/* A seller's own website (Wix, Shopify, WooCommerce) has no category to choose. */}
          {p.needsCategory === false ? null : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${p.categoryLabel}: ${p.category?.name ?? "not chosen"}${p.canSearch ? ". Change" : ""}`}
              disabled={!p.canSearch || replanning}
              onPress={() => {
                handoff.setCategory({
                  accountId: p.accountId,
                  label: p.categoryLabel,
                  suggestions: p.suggestions,
                  onChoose: onCategory,
                });
                router.push("/category");
              }}
              style={({ pressed }) => [styles.field, pressed ? styles.pressed : null]}
            >
              <View style={styles.flex}>
                <Text variant="small" tone={p.category ? "ink2" : "badInk"}>
                  {p.categoryLabel}
                </Text>
                <Text tone={p.category ? "ink" : "badInk"}>
                  {replanning ? "Checking…" : (p.category?.name ?? "Not chosen")}
                </Text>
              </View>
              {p.canSearch ? <IconChevron size={18} color={colour.ink3} /> : null}
            </Pressable>
          )}
          {p.problems.map((x) => (
            <View key={x} style={styles.line}>
              <IconAlert size={18} color={colour.badInk} />
              <Text variant="small" tone="badInk" style={styles.flex}>
                {x}
              </Text>
            </View>
          ))}
          {missing.map((r) => (
            <Question key={r.name} r={r} value={value(r.name)} missing onChange={(v) => onAnswer(r.name, v)} />
          ))}
          {filled.length ? (
            showAll ? (
              p.requirements
                .filter((r) => !p.missing.includes(r.name))
                .map((r) => (
                  <Question
                    key={r.name}
                    r={r}
                    value={value(r.name)}
                    missing={false}
                    onChange={(v) => onAnswer(r.name, v)}
                  />
                ))
            ) : (
              <View style={styles.filled}>
                {SOURCE_LABEL.map(([source, heading]) => {
                  const group = filled.filter((r) => (p.sources[r.name] ?? "product") === source);
                  if (group.length === 0) return null;
                  return (
                    <View key={source} style={styles.line}>
                      {/* Guessed from the title: flagged with the warning icon, as the web flags it in amber. */}
                      {source === "title" ? <IconAlert size={16} color={colour.warnInk} /> : null}
                      <Text variant="small" tone={source === "title" ? "ink" : "ink2"} style={styles.flex}>
                        {heading}:{" "}
                        {group
                          .slice(0, 6)
                          .map((r) => `${r.label}: ${shown(r, p.values[r.name] as string)}`)
                          .join(" · ")}
                        {group.length > 6 ? ` · +${group.length - 6} more` : ""}
                      </Text>
                    </View>
                  );
                })}
                <Button tone="plain" label="Edit these" onPress={() => setShowAll(true)} />
              </View>
            )
          ) : null}
        </>
      ) : null}
    </Card>
  );
}

/** A value as the marketplace labels it ("Paperback" for "PB"). */
function shown(r: SellOnRequirement, v: string): string {
  const i = r.values.indexOf(v);
  return i >= 0 && r.valueLabels[i] ? (r.valueLabels[i] as string) : v;
}

/** One marketplace question: a picker where it lists values, else the seller's words. */
function Question({
  r,
  value,
  missing,
  onChange,
}: {
  r: SellOnRequirement;
  value: string;
  missing: boolean;
  onChange: (v: string) => void;
}) {
  const label = `${r.label}${r.required ? " *" : ""}`;
  if (r.values.length) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${r.label}: ${value ? shown(r, value) : "not chosen"}`}
        onPress={() => {
          handoff.setChooser({
            title: r.label,
            options: r.values.map((v, i) => ({ value: v, label: r.valueLabels[i] || v })),
            current: value,
            allowCustom: !r.selectionOnly,
            onChoose: onChange,
          });
          router.push("/choose");
        }}
        style={({ pressed }) => [
          styles.field,
          missing && !value ? styles.fieldMissing : null,
          pressed ? styles.pressed : null,
        ]}
      >
        <View style={styles.flex}>
          <Text variant="small" tone={missing && !value ? "badInk" : "ink2"}>
            {label}
          </Text>
          <Text tone={value ? "ink" : "ink3"}>{value ? shown(r, value) : "Choose"}</Text>
        </View>
        <IconChevron size={18} color={colour.ink3} />
      </Pressable>
    );
  }
  return (
    <View style={styles.question}>
      <Text variant="small" tone={missing && !value ? "badInk" : "ink2"}>
        {label}
      </Text>
      <TextInput
        value={value}
        onChangeText={onChange}
        accessibilityLabel={r.label}
        placeholderTextColor={colour.ink3}
        style={[styles.input, missing && !value ? styles.fieldMissing : null]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: colour.page },
  flex: { flex: 1 },
  body: { paddingTop: space.xxl, paddingHorizontal: space.xl, gap: space.l },
  titleRow: { flexDirection: "row", alignItems: "center" },
  loading: { gap: space.m },
  head: { flexDirection: "row", alignItems: "center", gap: space.m, minHeight: TOUCH },
  box: {
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: colour.lineStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  boxOn: { backgroundColor: colour.orange600, borderColor: colour.orange600 },
  problem: { backgroundColor: colour.warnTint, borderRadius: radius.field, padding: space.m, gap: space.s },
  line: { flexDirection: "row", gap: space.s, alignItems: "flex-start" },
  field: {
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
  fieldMissing: { borderColor: colour.bad },
  pressed: { backgroundColor: colour.sunk },
  question: { gap: 6 },
  input: {
    ...type.body,
    minHeight: TOUCH,
    borderRadius: radius.field,
    borderWidth: 1,
    borderColor: colour.line,
    backgroundColor: colour.surface,
    paddingHorizontal: 14,
    color: colour.ink,
  },
  filled: { gap: 4 },
  dock: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingTop: space.m,
    paddingHorizontal: space.xl,
    backgroundColor: colour.page,
    borderTopWidth: 1,
    borderTopColor: colour.line,
  },
  dockRow: { flexDirection: "row", gap: space.s, alignItems: "center" },
  dockSave: { width: 110 },
});
