import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSession } from "../lib/session";
import { Button } from "../ui/Button";
import { Screen } from "../ui/primitives";
import { Text } from "../ui/Text";

/**
 * A workspace locked for billing. Store rules: no reason that implies payment, no link, no
 * instructions to pay anywhere. Only what the seller can do here. It checks again by itself when
 * the app comes back to the front, so a workspace sorted out elsewhere opens without a restart.
 */
export default function Locked() {
  const { state, signOut, switchWorkspace, reload } = useSession();
  const [busy, setBusy] = useState(false);
  if (state.status !== "ready") return null;
  const others = state.me.workspaces.filter((w) => w.id !== state.me.workspace.id);
  return (
    <Screen>
      <View style={styles.head}>
        <Text variant="title" accessibilityRole="header">
          {state.me.workspace.name}
        </Text>
        <Text tone="ink2">This workspace can't be used in the app right now.</Text>
      </View>
      <Button
        label="Check again"
        busy={busy}
        onPress={async () => {
          setBusy(true);
          await reload();
          setBusy(false);
        }}
      />
      {others.map((w) => (
        <Button key={w.id} tone="tertiary" label={`Switch to ${w.name}`} onPress={() => switchWorkspace(w.id)} />
      ))}
      <Button tone="tertiary" label="Sign out" onPress={signOut} />
    </Screen>
  );
}

const styles = StyleSheet.create({ head: { gap: 8, marginTop: 24, marginBottom: 8 } });
