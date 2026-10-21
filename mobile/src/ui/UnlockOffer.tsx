import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useUnlock } from "../lib/biometric";
import { space } from "../theme/tokens";
import { Button } from "./Button";
import { Card, Notice } from "./primitives";
import { Text } from "./Text";

/** Offered once on Home after signing in, on phones with Face ID, Touch ID or a fingerprint set up. */
export function UnlockOffer() {
  const unlock = useUnlock();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (unlock.loading || !unlock.kind || unlock.on || unlock.asked) return null;
  return (
    <Card>
      <Text variant="bodyStrong">Lock Mastore with {unlock.kind}?</Text>
      <Text tone="ink2">
        Mastore will ask for {unlock.kind} when it opens and after 5 minutes away. Change it any time in More.
      </Text>
      {failed ? <Notice kind="error">{unlock.kind} didn't confirm, so the lock is still off.</Notice> : null}
      <View style={styles.actions}>
        <Button
          tone="secondary"
          label="Turn on"
          busy={busy}
          onPress={async () => {
            setBusy(true);
            setFailed(!(await unlock.setOn(true)));
            setBusy(false);
          }}
        />
        <Button tone="plain" label="Not now" onPress={() => void unlock.dismissOffer()} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({ actions: { gap: space.xs } });
