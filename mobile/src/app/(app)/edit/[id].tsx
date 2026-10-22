import type { EditProductResponse, ProductFields, UpdateProductRequest } from "@contract/app-v1";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { BackHandler, Pressable, StyleSheet, View } from "react-native";
import { ApiError, api } from "../../../lib/api";
import { setFlash } from "../../../lib/flash";
import { useMe } from "../../../lib/session";
import { useScreen } from "../../../lib/useScreen";
import { colour, radius, space, TOUCH } from "../../../theme/tokens";
import { Back } from "../../../ui/Back";
import { Button } from "../../../ui/Button";
import { IconCheck } from "../../../ui/icons";
import { type Draft, draftFrom, fieldsOf, ProductForm } from "../../../ui/ProductForm";
import { Notice, Screen, Skeleton } from "../../../ui/primitives";
import { Text } from "../../../ui/Text";

/** Only what the seller changed, as the web sends only changed fields. */
function changed(before: ProductFields, after: ProductFields): Partial<ProductFields> {
  const out: Partial<ProductFields> = {};
  for (const k of Object.keys(after) as (keyof ProductFields)[]) {
    if (JSON.stringify(after[k]) !== JSON.stringify(before[k])) Object.assign(out, { [k]: after[k] });
  }
  return out;
}

/** Edit details: every field on one list, each opening its question; then where the changes go. */
export default function EditProduct() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const me = useMe();
  const screen = useScreen<EditProductResponse>(`products/${id}/edit`);
  // Set once the form is saved and the product has live listings: "Send these changes to".
  const [sending, setSending] = useState<{ fields: Partial<ProductFields>; itemType?: Draft["itemType"] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (screen.status !== "ready") {
    return (
      <Screen>
        <Back label="Product" fallback={`/product/${id}`} />
        {screen.status === "loading" ? <Skeleton height={320} /> : <Notice kind="error">{screen.error.message}</Notice>}
      </Screen>
    );
  }
  const e = screen.data;

  const save = async (req: UpdateProductRequest) => {
    setError(null);
    setBusy(true);
    try {
      const r = await api<{ notice: string }>(`products/${id}/update`, { method: "POST", body: req });
      setFlash(`product:${id}`, { kind: "ok", text: r.notice });
      router.back();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Mastore couldn't save that just now. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  if (sending) {
    return (
      <SendTo
        listings={e.listings}
        busy={busy}
        error={error}
        onBack={() => setSending(null)}
        onSave={(sendTo) =>
          void save({ fields: sending.fields, ...(sending.itemType ? { itemType: sending.itemType } : {}), sendTo })
        }
      />
    );
  }

  return (
    <ProductForm
      mode="edit"
      initial={{ ...draftFrom(e.fields, e.itemType), quantity: e.onHand }}
      workspaceId={me.workspace.id}
      folder={e.id}
      barcodeFound={e.barcodeFound}
      busy={busy}
      error={error}
      onCancel={() => router.back()}
      onSubmit={(d) => {
        // Both sides normalised the same way (trimmed, pence), so text the seller didn't touch is never sent out.
        const fields = changed(fieldsOf(draftFrom(e.fields, e.itemType)), fieldsOf(d));
        // An empty description means "leave it as it is", as on the web.
        if (fields.description === "") delete fields.description;
        const itemType = d.itemType !== e.itemType ? d.itemType : undefined;
        if (Object.keys(fields).length === 0 && !itemType) {
          router.back();
          return;
        }
        // What only Mastore keeps (cost, colour, size, material, barcode, type) has nowhere to be sent.
        const sendsOut = ["title", "description", "priceMinor", "condition", "brand", "photos"].some(
          (k) => k in fields,
        );
        if (e.listings.length && sendsOut) setSending({ fields, ...(itemType ? { itemType } : {}) });
        else void save({ fields, ...(itemType ? { itemType } : {}), sendTo: null });
      }}
    />
  );
}

/** "Send these changes to": every live listing ticked; one left unticked keeps its own values from then on. */
function SendTo({
  listings,
  busy,
  error,
  onBack,
  onSave,
}: {
  listings: EditProductResponse["listings"];
  busy: boolean;
  error: string | null;
  onBack: () => void;
  onSave: (sendTo: string[] | null) => void;
}) {
  const [ticked, setTicked] = useState(() => new Set(listings.map((l) => l.id)));
  // Android's back returns to the form, never out of Edit with the changes lost.
  const backRef = useRef(onBack);
  backRef.current = onBack;
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        backRef.current();
        return true;
      });
      return () => sub.remove();
    }, []),
  );
  return (
    <Screen>
      <Pressable accessibilityRole="button" onPress={onBack} hitSlop={8} style={styles.back}>
        <Text variant="bodyStrong" tone="ink2">
          ‹ Edit details
        </Text>
      </Pressable>
      <Text variant="largeTitle" accessibilityRole="header">
        Send these changes to
      </Text>
      <Text tone="ink2">
        A marketplace you untick keeps its own title, price or description from now on, until you use the product's
        again from its row.
      </Text>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <View style={styles.list}>
        {listings.map((l, i) => {
          const on = ticked.has(l.id);
          return (
            <Pressable
              key={l.id}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: on }}
              onPress={() =>
                setTicked((t) => {
                  const n = new Set(t);
                  if (on) n.delete(l.id);
                  else n.add(l.id);
                  return n;
                })
              }
              style={({ pressed }) => [styles.row, i > 0 ? styles.divider : null, pressed ? styles.pressed : null]}
            >
              <View style={[styles.box, on ? styles.boxOn : null]}>
                {on ? <IconCheck size={16} color={colour.white} /> : null}
              </View>
              <View style={styles.flex}>
                <Text variant="bodyStrong">{l.channelName}</Text>
                <Text variant="small" tone="ink2">
                  {l.accountName}
                  {l.keepsOwn.length ? ` · keeps its own ${l.keepsOwn.join(" and ")}` : ""}
                </Text>
              </View>
            </Pressable>
          );
        })}
      </View>
      <Button
        label="Save changes"
        busy={busy}
        onPress={() => onSave(ticked.size === listings.length ? null : [...ticked])}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  back: { minHeight: TOUCH, justifyContent: "center", alignSelf: "flex-start" },
  list: {
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colour.line,
    backgroundColor: colour.surface,
    overflow: "hidden",
  },
  row: { minHeight: TOUCH, flexDirection: "row", alignItems: "center", gap: space.m, padding: space.l },
  divider: { borderTopWidth: 1, borderTopColor: colour.line },
  pressed: { backgroundColor: colour.sunk },
  flex: { flex: 1 },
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
});
