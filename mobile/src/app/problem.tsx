import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSession } from "../lib/session";
import { Button } from "../ui/Button";
import { Screen } from "../ui/primitives";
import { Text } from "../ui/Text";

/**
 * Signed in, but nothing to show yet: offline, Mastore unreachable, or no workspace. Never a dead
 * end: Try again (also automatic when the app comes back to the front) or Sign out.
 */
export default function Problem() {
  const { state, reload, signOut } = useSession();
  const [busy, setBusy] = useState(false);
  if (state.status !== "problem") return null;
  const noWorkspace = state.code === "no_workspace";
  const offline = state.code === "offline";
  return (
    <Screen>
      <View style={styles.head}>
        <Text variant="title" accessibilityRole="header">
          {noWorkspace ? "No workspace" : offline ? "You're offline" : "Can't reach Mastore"}
        </Text>
        <Text tone="ink2">
          {noWorkspace
            ? "This login isn't part of a Mastore workspace yet. If someone invited you, accept the invitation in their email, then check again."
            : offline
              ? "Check your connection. Mastore opens as soon as you're back online."
              : state.message}
        </Text>
      </View>
      <Button
        label={noWorkspace ? "Check again" : "Try again"}
        busy={busy}
        onPress={async () => {
          setBusy(true);
          await reload();
          setBusy(false);
        }}
      />
      <Button tone="tertiary" label="Sign out" onPress={signOut} />
    </Screen>
  );
}

const styles = StyleSheet.create({ head: { gap: 8, marginTop: 24, marginBottom: 8 } });
