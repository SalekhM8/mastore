import { useEffect, useState } from "react";
import { Linking, StyleSheet, View } from "react-native";
import { dismissPushOffer, type PushState, pushOffered, pushState, turnOnPush } from "../lib/notifications";
import { space } from "../theme/tokens";
import { Button } from "./Button";
import { Card, Notice } from "./primitives";
import { Text } from "./Text";

/** Offered once on Home, on a phone that can get notifications: sales and problems as they happen. */
export function NotifyOffer() {
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PushState | null>(null);
  useEffect(() => {
    void (async () => {
      const [offered, state] = await Promise.all([pushOffered(), pushState()]);
      setShow(!offered && state === "off");
    })();
  }, []);
  if (!show) return null;
  return (
    <Card>
      <Text variant="bodyStrong">Get told about sales and problems?</Text>
      <Text tone="ink2">
        A notification for each sale and anything that needs you. Quiet from 10pm to 7am, except selling the same item
        twice or a marketplace disconnecting. Change any of it in More › Notifications.
      </Text>
      {result === "denied" ? (
        <Notice kind="error">Notifications are off for Mastore in your phone's settings.</Notice>
      ) : null}
      <View style={styles.actions}>
        {result === "denied" ? (
          <Button tone="secondary" label="Open Settings" onPress={() => void Linking.openSettings()} />
        ) : (
          <Button
            tone="secondary"
            label="Turn on"
            busy={busy}
            onPress={async () => {
              setBusy(true);
              const r = await turnOnPush();
              setBusy(false);
              setResult(r);
              if (r === "on") setShow(false);
            }}
          />
        )}
        <Button
          tone="plain"
          label="Not now"
          onPress={() => {
            void dismissPushOffer();
            setShow(false);
          }}
        />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({ actions: { gap: space.xs } });
