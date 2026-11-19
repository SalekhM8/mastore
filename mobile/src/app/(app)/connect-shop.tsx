import { router } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { connectMarketplace } from "../../lib/connect";
import { handoff } from "../../lib/handoff";
import { space } from "../../theme/tokens";
import { Button } from "../../ui/Button";
import { Field, Notice } from "../../ui/primitives";
import { Sheet } from "../../ui/Sheet";
import { Text } from "../../ui/Text";

/**
 * Shopify and WooCommerce: the store's address, then its sign-in, as the web's /connect/[channel]/shop.
 * Mastore checks the address before any browser opens; one it refuses is said here, to fix and retry.
 * The sheet stays open under the sign-in browser and closes once the shop is connected.
 */
export default function ConnectShop() {
  const [spec] = useState(() => handoff.shopAddress());
  const [shop, setShop] = useState(spec?.value ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!spec) {
    return (
      <View style={styles.empty}>
        <Notice>Start again from Marketplaces.</Notice>
        <Button tone="plain" label="Close" onPress={() => router.back()} />
      </View>
    );
  }
  const go = async () => {
    const given = shop.trim();
    if (!given) {
      setError(`Enter your ${spec.ask.label.toLowerCase()}.`);
      return;
    }
    setError(null);
    setBusy(true);
    const r = await connectMarketplace(spec.channel, given);
    setBusy(false);
    if (r.kind === "error") setError(r.message);
    if (r.kind !== "connected") return;
    router.back();
    spec.onConnected(r);
  };
  return (
    <Sheet scroll title={spec.ask.title}>
      <Text tone="ink2">{spec.ask.description}</Text>
      <View style={styles.gap}>
        <Field
          label={spec.ask.label}
          value={shop}
          onChangeText={(t) => {
            setShop(t);
            setError(null);
          }}
          placeholder={spec.ask.placeholder}
          keyboardType="url"
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          autoComplete="url"
          textContentType="URL"
          returnKeyType="go"
          onSubmitEditing={() => void go()}
          maxLength={200}
          error={error}
        />
        <Text variant="small" tone="ink3">
          {spec.ask.hint}
        </Text>
      </View>
      <Button
        label="Continue"
        busy={busy}
        accessibilityHint={`Opens ${spec.channelName} to approve Mastore`}
        onPress={() => void go()}
      />
      <Button tone="plain" label="Cancel" disabled={busy} onPress={() => router.back()} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  empty: { padding: space.xl, gap: space.l },
  gap: { gap: space.xs },
});
