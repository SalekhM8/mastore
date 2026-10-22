import type { LookupResponse } from "@contract/app-v1";
import { type BarcodeScanningResult, CameraView, useCameraPermissions } from "expo-camera";
import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Linking, Platform, StyleSheet, View } from "react-native";
import { ApiError, api } from "../../lib/api";
import { handoff } from "../../lib/handoff";
import { colour, radius } from "../../theme/tokens";
import { Back } from "../../ui/Back";
import { Button } from "../../ui/Button";
import { Field, Notice, Screen } from "../../ui/primitives";
import { Text } from "../../ui/Text";

/**
 * Scan a barcode or ISBN. From Products: opens the product that has it, or starts a new one from it
 * (a book's title found from its ISBN where a connected shop can look it up). From the product form:
 * fills the barcode field.
 */
export default function Scan() {
  const [permission, requestPermission] = useCameraPermissions();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One scan at a time: the camera reports the same code many times a second.
  const handled = useRef(false);
  const target = useRef(handoff.takeScanTarget());
  useEffect(() => {
    if (permission && !permission.granted && permission.canAskAgain) void requestPermission();
  }, [permission, requestPermission]);

  // A typed code always goes; a camera code only while scanning is armed (it stays paused after a failure).
  const use = async (raw: string, typedByHand = false) => {
    const code = raw.trim();
    if (!code || (handled.current && !typedByHand) || busy) return;
    handled.current = true;
    if (Platform.OS !== "web") void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    if (target.current) {
      target.current(code);
      router.back();
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const r = await api<LookupResponse>(`lookup?code=${encodeURIComponent(code)}`);
      if (r.kind === "product") {
        router.replace(`/product/${r.productId}`);
        return;
      }
      // A barcode (digits, up to the web's 20) starts the new product's barcode; anything else is a SKU.
      const asBarcode = /^\d{6,20}$/.test(r.barcode);
      router.replace({
        pathname: "/new",
        params: {
          ...(asBarcode ? { barcode: r.barcode } : { sku: r.barcode.slice(0, 80) }),
          title: r.book?.title ?? "",
          note: r.book?.title
            ? `Found from the ISBN: ${r.book.title}${r.book.author ? ` by ${r.book.author}` : ""}. Its author and language fill each marketplace's details.`
            : r.couldNotLook
              ? "This looks like an ISBN, but none of your connected marketplaces can look books up (Amazon can), so the title is empty."
              : asBarcode
                ? "Not in your products yet: a new one starts with this barcode."
                : "Not in your products yet: a new one starts with this as its SKU.",
        },
      });
    } catch (e) {
      // Paused until the seller chooses to try again: the camera is still on the same code.
      setError(e instanceof ApiError ? e.message : "Mastore couldn't check that code just now. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const camera = permission?.granted ? (
    <View style={styles.camera}>
      <CameraView
        style={StyleSheet.absoluteFill}
        facing="back"
        barcodeScannerSettings={{ barcodeTypes: ["ean13", "ean8", "upc_a", "upc_e", "code128"] }}
        onBarcodeScanned={busy ? undefined : (r: BarcodeScanningResult) => void use(r.data)}
      />
      <View pointerEvents="none" style={styles.frame} />
    </View>
  ) : permission && !permission.canAskAgain ? (
    <Notice>Mastore can't use the camera. Allow it in Settings, or type the code below.</Notice>
  ) : null;

  return (
    <Screen>
      <Back label={target.current ? "Back" : "Products"} fallback="/products" />
      <Text variant="largeTitle" accessibilityRole="header">
        Scan a barcode
      </Text>
      <Text tone="ink2">
        {target.current
          ? "Point the camera at the barcode. It fills the barcode field."
          : "Point the camera at a barcode or a book's ISBN. If it is one of your products, it opens; if not, a new product starts with it."}
      </Text>
      {camera}
      {permission && !permission.granted && !permission.canAskAgain && Platform.OS !== "web" ? (
        <Button tone="tertiary" label="Open Settings" onPress={() => void Linking.openSettings()} />
      ) : null}
      {error ? (
        <>
          <Notice kind="error">{error}</Notice>
          <Button
            tone="secondary"
            label="Scan again"
            onPress={() => {
              setError(null);
              handled.current = false;
            }}
          />
        </>
      ) : null}
      {busy ? <Notice>Checking {typed || "the code"}…</Notice> : null}
      <Field
        label="Or type it (barcode, ISBN or SKU)"
        value={typed}
        onChangeText={setTyped}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="done"
        onSubmitEditing={() => void use(typed, true)}
        maxLength={40}
      />
      <Button
        tone="secondary"
        label="Use this code"
        disabled={!typed.trim()}
        busy={busy}
        onPress={() => void use(typed, true)}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  camera: { height: 280, borderRadius: radius.card, overflow: "hidden", backgroundColor: colour.ink },
  frame: {
    position: "absolute",
    left: "12%",
    right: "12%",
    top: "32%",
    bottom: "32%",
    borderRadius: radius.field,
    borderWidth: 3,
    borderColor: colour.white,
  },
});
