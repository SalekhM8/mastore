import * as Haptics from "expo-haptics";
import { useEffect, useState } from "react";
import { Platform, Pressable, StyleSheet, TextInput, View } from "react-native";
import { colour, radius, TOUCH, type } from "../theme/tokens";
import { Button } from "./Button";
import { IconMinus, IconPlus } from "./icons";
import { KeyboardDone } from "./KeyboardDone";
import { Text } from "./Text";

const MAX = 100_000;

/**
 * "Set stock to", as on the web's product page: an exact number, sent once with "Update stock
 * everywhere". The stepper only changes the number on screen; nothing is sent per tap.
 */
export function StockStepper({
  onHand,
  busy,
  onSave,
}: {
  onHand: number;
  busy: boolean;
  onSave: (quantity: number) => void;
}) {
  const [value, setValue] = useState(String(onHand));
  // A live change to the real count (a sale) resets an untouched stepper to it.
  const [base, setBase] = useState(onHand);
  useEffect(() => {
    if (onHand !== base) {
      setValue((v) => (v === String(base) ? String(onHand) : v));
      setBase(onHand);
    }
  }, [onHand, base]);

  const n = /^\d+$/.test(value) ? Number(value) : null;
  const valid = n !== null && n <= MAX;
  const step = (d: number) => {
    const next = Math.max(0, Math.min(MAX, (n ?? onHand) + d));
    if (Platform.OS !== "web") void Haptics.selectionAsync();
    setValue(String(next));
  };

  return (
    <View style={styles.wrap}>
      <Text variant="smallStrong" tone="ink2" nativeID="stock-label">
        Set stock to
      </Text>
      <View style={styles.row}>
        <StepButton label="One fewer" disabled={busy || (n ?? 0) <= 0} onPress={() => step(-1)} plus={false} />
        <TextInput
          value={value}
          onChangeText={(t) => setValue(t.replace(/[^\d]/g, "").slice(0, 6))}
          keyboardType="number-pad"
          selectTextOnFocus
          editable={!busy}
          accessibilityLabel="Set stock to"
          accessibilityLabelledBy="stock-label"
          inputAccessoryViewID="stock-done"
          style={[styles.input, !valid ? styles.inputError : null]}
        />
        <StepButton label="One more" disabled={busy || (n ?? 0) >= MAX} onPress={() => step(1)} plus />
      </View>
      {!valid ? (
        <Text variant="small" tone="badInk" accessibilityLiveRegion="polite">
          Enter a whole number from 0 to 100,000.
        </Text>
      ) : null}
      <KeyboardDone id="stock-done" />
      <Button
        label="Update stock everywhere"
        busy={busy}
        disabled={!valid}
        onPress={() => {
          if (n !== null && valid) onSave(n);
        }}
      />
      <Text variant="small" tone="ink2">
        Every live listing gets the new quantity, less any hold-back. Most marketplaces show it within a minute; Amazon
        takes 5 to 15 minutes and shows 1 fewer by default.
      </Text>
    </View>
  );
}

function StepButton({
  label,
  plus,
  disabled,
  onPress,
}: {
  label: string;
  plus: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const Icon = plus ? IconPlus : IconMinus;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [styles.step, pressed ? styles.stepPressed : null, disabled ? styles.stepDisabled : null]}
    >
      <Icon size={22} color={disabled ? colour.ink4 : colour.ink} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 10 },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  step: {
    width: 52,
    height: 52,
    borderRadius: radius.control,
    borderWidth: 1,
    borderColor: colour.line,
    backgroundColor: colour.surface,
    alignItems: "center",
    justifyContent: "center",
  },
  stepPressed: { backgroundColor: colour.sunk },
  stepDisabled: { backgroundColor: colour.sunk },
  input: {
    ...type.stat,
    flex: 1,
    // Without it the browser preview sizes the box to its default width and it runs out of the card.
    minWidth: 0,
    minHeight: Math.max(TOUCH, 52),
    textAlign: "center",
    borderRadius: radius.field,
    borderWidth: 1,
    borderColor: colour.line,
    backgroundColor: colour.surface,
    color: colour.ink,
  },
  inputError: { borderColor: colour.bad },
});
