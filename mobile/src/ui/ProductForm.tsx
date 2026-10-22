import { CONDITION_LABEL, type Condition, type ProductFields } from "@contract/app-v1";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { BackHandler, Pressable, StyleSheet, View } from "react-native";
import { parsePounds, pounds } from "../lib/format";
import { handoff } from "../lib/handoff";
import { colour, radius, space, TOUCH } from "../theme/tokens";
import { Button } from "./Button";
import { IconCheck, IconChevron, IconMinus, IconPlus } from "./icons";
import { KeyboardDone } from "./KeyboardDone";
import { PhotoEditor } from "./PhotoEditor";
import { Field, Notice, Screen } from "./primitives";
import { Text } from "./Text";

/** What the form holds while the seller fills it in: text as typed, money as typed. */
export interface Draft {
  title: string;
  description: string;
  price: string;
  quantity: number;
  condition: Condition;
  brand: string;
  colour: string;
  size: string;
  material: string;
  cost: string;
  barcode: string;
  sku: string;
  photos: string[];
  itemType: "unique" | "stocked";
}

export function draftFrom(f: ProductFields, itemType: Draft["itemType"]): Draft {
  return {
    title: f.title,
    description: f.description,
    price: (f.priceMinor / 100).toFixed(2),
    quantity: 1,
    condition: f.condition,
    brand: f.brand,
    colour: f.colour,
    size: f.size,
    material: f.material,
    cost: f.costMinor === null ? "" : (f.costMinor / 100).toFixed(2),
    barcode: f.barcode,
    sku: "",
    photos: f.photos,
    itemType,
  };
}

export const EMPTY: Draft = {
  title: "",
  description: "",
  price: "",
  quantity: 1,
  condition: "used_very_good",
  brand: "",
  colour: "",
  size: "",
  material: "",
  cost: "",
  barcode: "",
  sku: "",
  photos: [],
  itemType: "unique",
};

type Step = "title" | "photos" | "price" | "stock" | "condition" | "details" | "description" | "type";

/** The new product's questions, one per screen (docs/mobile-app.md): the web form's fields, in its order of importance. */
const NEW_STEPS: Step[] = ["title", "photos", "price", "stock", "condition", "details", "description"];
/** Editing: every field but stock (changed on the product page) and SKU, plus the item type, as the web's edit form. */
const EDIT_STEPS: Step[] = ["title", "photos", "price", "condition", "details", "description", "type"];

const STEP_TITLE: Record<Step, string> = {
  title: "Title",
  photos: "Photos",
  price: "Price",
  stock: "Stock",
  condition: "Condition",
  details: "Details",
  description: "Description",
  type: "Type",
};

/** The web form's limits (src/app/app/catalogue/actions.ts). Null when the step is fine. */
function problem(step: Step, d: Draft, mode: "new" | "edit"): string | null {
  switch (step) {
    case "title":
      return d.title.trim().length < 1 || d.title.trim().length > 80 ? "A title needs 1 to 80 characters." : null;
    case "price":
      return parsePounds(d.price) === null ? "Enter a price like 45 or 44.99." : null;
    case "stock":
      return d.quantity < 1 || d.quantity > 100000 ? "Enter a whole number from 1 to 100,000." : null;
    case "description":
      if (mode === "new" && !d.description.trim()) return "Add a description: every marketplace shows one.";
      return d.description.length > 20000 ? "A description can have up to 20,000 characters." : null;
    case "details": {
      if (
        d.cost.trim() &&
        (!Number.isFinite(Number(d.cost.replace(/[£,\s]/g, ""))) || Number(d.cost.replace(/[£,\s]/g, "")) < 0)
      )
        return "Enter a cost like 4 or 3.50, or leave it empty.";
      const long = (
        [
          ["Brand", d.brand, 65],
          ["Colour", d.colour, 40],
          ["Size", d.size, 40],
          ["Material", d.material, 60],
          ["Barcode", d.barcode, 20],
          ["SKU", d.sku, 80],
        ] as const
      ).find(([, v, max]) => v.trim().length > max);
      return long ? `${long[0]} can have up to ${long[2]} characters.` : null;
    }
    case "type":
      return d.itemType === "unique" && d.quantity > 1
        ? "A one-off item can't have more than 1 in stock. Set the stock to 1 first."
        : null;
    default:
      return null;
  }
}

/** The step's value in a line, for the edit overview. */
function summary(step: Step, d: Draft): string {
  switch (step) {
    case "title":
      return d.title;
    case "photos":
      return d.photos.length ? `${d.photos.length} photo${d.photos.length === 1 ? "" : "s"}` : "None yet";
    case "price": {
      const p = parsePounds(d.price);
      return p === null ? "Not set" : pounds(p);
    }
    case "stock":
      return String(d.quantity);
    case "condition":
      return CONDITION_LABEL[d.condition];
    case "details":
      return [d.brand, d.colour, d.size, d.material, d.barcode].filter((x) => x.trim()).join(" · ") || "None";
    case "description":
      return d.description.trim() ? d.description.trim().slice(0, 80) : "Unchanged";
    case "type":
      return d.itemType === "unique" ? "One-off item" : "Stocked item";
  }
}

/**
 * New product and Edit details. New asks one question per screen with Back and Next; Edit shows every
 * field on one list, each opening its question, and saves once.
 */
export function ProductForm({
  mode,
  initial,
  workspaceId,
  folder,
  barcodeFound,
  note,
  busy,
  error,
  onSubmit,
  onCancel,
}: {
  mode: "new" | "edit";
  initial: Draft;
  workspaceId: string;
  /** The photos' folder: `new-<uuid>` for a new product, the product's id when editing (as the web). */
  folder: string;
  barcodeFound?: string | null;
  /** Shown on the first question: what a scan found, or why it found nothing. */
  note?: string | null;
  busy: boolean;
  error: string | null;
  onSubmit: (d: Draft) => void;
  onCancel: () => void;
}) {
  const steps = mode === "new" ? NEW_STEPS : EDIT_STEPS;
  const [d, setD] = useState<Draft>(initial);
  // New: the step on screen. Edit: null is the overview.
  const [at, setAt] = useState<number | null>(mode === "new" ? 0 : null);
  const [shown, setShown] = useState<string | null>(null);
  // Uploads in progress, kept here so they finish into the form even after the seller moves on from Photos.
  const [pending, setPending] = useState(0);
  const uploading = pending > 0;
  const updatePhotos = (fn: (photos: string[]) => string[]) => setD((x) => ({ ...x, photos: fn(x.photos) }));
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }));
  const step = at === null ? null : steps[at];

  const back = () => {
    setShown(null);
    if (mode === "edit") {
      if (at === null) onCancel();
      else setAt(null);
      return;
    }
    if (at === 0 || at === null) onCancel();
    else setAt(at - 1);
  };
  // Android's back button walks the questions back, as the on-screen Back does, but only while this
  // screen is on top: the scanner or a picker over it handles its own back.
  const backRef = useRef(back);
  backRef.current = back;
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        backRef.current();
        return true;
      });
      return () => sub.remove();
    }, []),
  );

  const next = () => {
    if (!step) return;
    const p = problem(step, d, mode);
    setShown(p);
    if (p) return;
    if (mode === "edit") setAt(null);
    else if (at !== null && at < steps.length - 1) setAt(at + 1);
    else onSubmit(d);
  };

  if (step === null) {
    const firstProblem = steps.map((s) => problem(s, d, mode)).find(Boolean) ?? null;
    return (
      <Screen>
        <Pressable accessibilityRole="button" onPress={back} hitSlop={8} style={styles.back}>
          <IconChevron dir="left" size={20} color={colour.ink2} />
          <Text variant="bodyStrong" tone="ink2">
            Product
          </Text>
        </Pressable>
        <Text variant="largeTitle" accessibilityRole="header">
          Edit details
        </Text>
        <Text tone="ink2">Change what you need. Only fields you change are sent to your marketplaces.</Text>
        {error ? <Notice kind="error">{error}</Notice> : null}
        <View style={styles.list}>
          {steps.map((s, i) => (
            <Pressable
              key={s}
              accessibilityRole="button"
              accessibilityLabel={`${STEP_TITLE[s]}: ${summary(s, d)}`}
              onPress={() => setAt(i)}
              style={({ pressed }) => [styles.row, i > 0 ? styles.divider : null, pressed ? styles.pressed : null]}
            >
              <View style={styles.flex}>
                <Text variant="small" tone="ink3">
                  {STEP_TITLE[s]}
                </Text>
                <Text numberOfLines={2}>{summary(s, d)}</Text>
              </View>
              <IconChevron size={18} color={colour.ink3} />
            </Pressable>
          ))}
        </View>
        {firstProblem ? <Notice kind="error">{firstProblem}</Notice> : null}
        <Button label="Save changes" busy={busy} disabled={!!firstProblem || uploading} onPress={() => onSubmit(d)} />
      </Screen>
    );
  }

  const last = mode === "new" && at === steps.length - 1;
  return (
    <Screen>
      <View style={styles.top}>
        <Pressable accessibilityRole="button" onPress={back} hitSlop={8} style={styles.back}>
          <IconChevron dir="left" size={20} color={colour.ink2} />
          <Text variant="bodyStrong" tone="ink2">
            {mode === "edit" ? "Edit details" : at === 0 ? "Cancel" : "Back"}
          </Text>
        </Pressable>
        {mode === "new" ? (
          <Text variant="small" tone="ink2" accessibilityLabel={`Question ${(at ?? 0) + 1} of ${steps.length}`}>
            {(at ?? 0) + 1} of {steps.length}
          </Text>
        ) : null}
      </View>
      {mode === "new" ? (
        <View style={styles.progress} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <View style={[styles.progressFill, { width: `${(((at ?? 0) + 1) / steps.length) * 100}%` }]} />
        </View>
      ) : null}
      <Text variant="largeTitle" accessibilityRole="header">
        {STEP_TITLE[step]}
      </Text>
      {note && at === 0 ? <Notice>{note}</Notice> : null}
      {error && (last || mode === "edit") ? <Notice kind="error">{error}</Notice> : null}

      <StepBody
        step={step}
        d={d}
        set={set}
        mode={mode}
        barcodeFound={barcodeFound ?? null}
        workspaceId={workspaceId}
        folder={folder}
        pending={pending}
        onPending={(by) => setPending((n) => n + by)}
        updatePhotos={updatePhotos}
        onNext={next}
      />

      {shown ? <Notice kind="error">{shown}</Notice> : null}
      <Button
        label={mode === "edit" ? "Done" : last ? "Add product" : "Next"}
        busy={last && busy}
        disabled={uploading}
        onPress={next}
      />
      {uploading ? (
        <Text variant="small" tone="ink2" style={styles.center}>
          Waiting for photos to finish uploading.
        </Text>
      ) : null}
    </Screen>
  );
}

function StepBody({
  step,
  d,
  set,
  mode,
  barcodeFound,
  workspaceId,
  folder,
  pending,
  onPending,
  updatePhotos,
  onNext,
}: {
  step: Step;
  d: Draft;
  set: (p: Partial<Draft>) => void;
  mode: "new" | "edit";
  barcodeFound: string | null;
  workspaceId: string;
  folder: string;
  pending: number;
  onPending: (by: number) => void;
  updatePhotos: (fn: (photos: string[]) => string[]) => void;
  onNext: () => void;
}) {
  switch (step) {
    case "title":
      return (
        <>
          <Field
            label="Title"
            value={d.title}
            onChangeText={(title) => set({ title })}
            maxLength={80}
            placeholder="Nike Air Max 90 UK 9 white"
            autoFocus={mode === "new" && !d.title}
            returnKeyType="next"
            onSubmitEditing={onNext}
          />
          <Text variant="small" tone="ink2">
            Up to 80 characters, eBay's limit. {d.title.trim().length} of 80.
          </Text>
          {mode === "new" ? (
            <Text variant="small" tone="ink2">
              Selling sizes or colours? Add each one as its own product for now.
            </Text>
          ) : null}
        </>
      );
    case "photos":
      return (
        <PhotoEditor
          photos={d.photos}
          update={updatePhotos}
          pending={pending}
          onPending={onPending}
          workspaceId={workspaceId}
          folder={folder}
        />
      );
    case "price":
      return (
        <>
          <Field
            label="Price, £"
            value={d.price}
            onChangeText={(price) => set({ price })}
            keyboardType="decimal-pad"
            inputAccessoryViewID="form-done"
            autoFocus={mode === "new" && !d.price}
            placeholder="12.50"
          />
          <KeyboardDone id="form-done" />
          <Text variant="small" tone="ink2">
            Each marketplace can add its own price rule from its shop settings.
          </Text>
        </>
      );
    case "stock":
      return (
        <>
          <View style={styles.stepper}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="One fewer"
              disabled={d.quantity <= 1}
              onPress={() => set({ quantity: Math.max(1, d.quantity - 1) })}
              style={styles.stepButton}
            >
              <IconMinus size={22} color={d.quantity <= 1 ? colour.ink4 : colour.ink} />
            </Pressable>
            <View style={styles.flex}>
              <Field
                label="Quantity in stock"
                value={String(d.quantity)}
                onChangeText={(t) => set({ quantity: Number(t.replace(/[^\d]/g, "").slice(0, 6) || "0") })}
                keyboardType="number-pad"
                inputAccessoryViewID="form-done"
              />
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="One more"
              onPress={() => set({ quantity: Math.min(100000, d.quantity + 1) })}
              style={styles.stepButton}
            >
              <IconPlus size={22} color={colour.ink} />
            </Pressable>
          </View>
          <KeyboardDone id="form-done" />
          <Text variant="small" tone="ink2">
            1 makes it a one-off item. More than 1 makes it a stocked item.
          </Text>
        </>
      );
    case "condition":
      return (
        <View style={styles.list} accessibilityRole="radiogroup" accessibilityLabel="Condition">
          {(Object.keys(CONDITION_LABEL) as Condition[]).map((c, i) => (
            <Pressable
              key={c}
              accessibilityRole="radio"
              accessibilityState={{ checked: d.condition === c }}
              onPress={() => set({ condition: c })}
              style={({ pressed }) => [styles.choice, i > 0 ? styles.divider : null, pressed ? styles.pressed : null]}
            >
              <Text variant={d.condition === c ? "bodyStrong" : "body"} style={styles.flex}>
                {CONDITION_LABEL[c]}
              </Text>
              {d.condition === c ? <IconCheck size={20} color={colour.orange600} /> : null}
            </Pressable>
          ))}
        </View>
      );
    case "details":
      return (
        <>
          <Field
            label="Brand"
            value={d.brand}
            onChangeText={(brand) => set({ brand })}
            maxLength={65}
            placeholder="Nike"
          />
          <View style={styles.barcode}>
            <View style={styles.flex}>
              <Field
                label="Barcode (EAN, UPC or ISBN)"
                value={d.barcode}
                onChangeText={(barcode) => set({ barcode: barcode.trim() })}
                keyboardType="number-pad"
                inputAccessoryViewID="form-done"
                maxLength={20}
              />
            </View>
            <Button
              tone="tertiary"
              label="Scan"
              onPress={() => {
                handoff.setScanTarget((code) => set({ barcode: code }));
                router.push("/scan");
              }}
            />
          </View>
          <KeyboardDone id="form-done" />
          <Text variant="small" tone="ink2">
            {barcodeFound ? `${barcodeFound}. ` : ""}Amazon matches its catalogue by barcode. Optional elsewhere.
          </Text>
          <Field label="Colour" value={d.colour} onChangeText={(colour) => set({ colour })} maxLength={40} />
          <Field label="Size" value={d.size} onChangeText={(size) => set({ size })} maxLength={40} />
          <Field label="Material" value={d.material} onChangeText={(material) => set({ material })} maxLength={60} />
          <Text variant="small" tone="ink2">
            Colour, size and material fill every marketplace's details. Leave blank if they do not apply.
          </Text>
          <Field
            label="Cost price, £ (optional)"
            value={d.cost}
            onChangeText={(cost) => set({ cost })}
            keyboardType="decimal-pad"
            inputAccessoryViewID="form-done"
          />
          {mode === "new" ? (
            <Field
              label="SKU, your stock code (optional)"
              value={d.sku}
              onChangeText={(sku) => set({ sku })}
              maxLength={80}
              autoCapitalize="characters"
              placeholder="Left blank, one is generated"
            />
          ) : null}
        </>
      );
    case "description":
      return (
        <>
          <Field
            label="Description"
            value={d.description}
            onChangeText={(description) => set({ description })}
            multiline
            maxLength={20000}
            placeholder="Condition, size, what is included."
            style={styles.multiline}
            textAlignVertical="top"
          />
          {mode === "edit" ? (
            <Text variant="small" tone="ink2">
              Only fields you change are sent. Leave it empty to leave every marketplace's description as it is.
            </Text>
          ) : null}
        </>
      );
    case "type":
      return (
        <View style={styles.list} accessibilityRole="radiogroup" accessibilityLabel="Type">
          {(
            [
              [
                "unique",
                "One-off item",
                "A single piece. When it sells it is ended everywhere, and no marketplace holds it back.",
              ],
              [
                "stocked",
                "Stocked item",
                "You have several of the same. Each sale takes one off, and a slow marketplace can be shown a few fewer.",
              ],
            ] as const
          ).map(([value, label, help], i) => (
            <Pressable
              key={value}
              accessibilityRole="radio"
              accessibilityState={{ checked: d.itemType === value }}
              onPress={() => set({ itemType: value })}
              style={({ pressed }) => [styles.choice, i > 0 ? styles.divider : null, pressed ? styles.pressed : null]}
            >
              <View style={styles.flex}>
                <Text variant={d.itemType === value ? "bodyStrong" : "body"}>{label}</Text>
                <Text variant="small" tone="ink2">
                  {help}
                </Text>
              </View>
              {d.itemType === value ? <IconCheck size={20} color={colour.orange600} /> : null}
            </Pressable>
          ))}
        </View>
      );
  }
}

const styles = StyleSheet.create({
  top: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  back: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    minHeight: TOUCH,
    alignSelf: "flex-start",
    marginLeft: -6,
  },
  progress: { height: 4, borderRadius: 2, backgroundColor: colour.line, overflow: "hidden" },
  progressFill: { height: 4, backgroundColor: colour.orange600 },
  list: {
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colour.line,
    backgroundColor: colour.surface,
    overflow: "hidden",
  },
  row: { minHeight: TOUCH, flexDirection: "row", alignItems: "center", gap: space.s, padding: space.l },
  choice: {
    minHeight: TOUCH,
    flexDirection: "row",
    alignItems: "center",
    gap: space.s,
    paddingHorizontal: space.l,
    paddingVertical: space.m,
  },
  divider: { borderTopWidth: 1, borderTopColor: colour.line },
  pressed: { backgroundColor: colour.sunk },
  flex: { flex: 1 },
  center: { textAlign: "center" },
  stepper: { flexDirection: "row", alignItems: "flex-end", gap: space.s },
  stepButton: {
    width: 52,
    height: 52,
    borderRadius: radius.control,
    borderWidth: 1,
    borderColor: colour.line,
    backgroundColor: colour.surface,
    alignItems: "center",
    justifyContent: "center",
  },
  barcode: { flexDirection: "row", alignItems: "flex-end", gap: space.s },
  multiline: { minHeight: 180, paddingTop: 12 },
});

/** The form's fields for the API: money in pence, text trimmed. */
export function fieldsOf(d: Draft): ProductFields {
  const cost = d.cost.trim() ? Math.round(Number(d.cost.replace(/[£,\s]/g, "")) * 100) : null;
  return {
    title: d.title.trim(),
    description: d.description.trim(),
    priceMinor: parsePounds(d.price) ?? 0,
    condition: d.condition,
    brand: d.brand.trim(),
    colour: d.colour.trim(),
    size: d.size.trim(),
    material: d.material.trim(),
    costMinor: cost,
    barcode: d.barcode.trim(),
    photos: d.photos,
  };
}
