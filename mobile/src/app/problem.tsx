import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSession } from "../lib/session";
import { Button } from "../ui/Button";
import { Screen } from "../ui/primitives";
import { Text } from "../ui/Text";

/** Signed in, but there is no workspace to show, or Mastore could not be reached. Never a dead end. */
export default function Problem() {
  const { state, reload, signOut } = useSession();
  const [busy, setBusy] = useState(false);
  if (state.status !== "problem") return null;
  const noWorkspace = state.code === "no_workspace";
  return (
    <Screen>
      <View style={styles.head}>
        <Text variant="title" accessibilityRole="header">
          {noWorkspace ? "No workspace" : "Can't reach Mastore"}
        </Text>
        <Text tone="ink2">
          {noWorkspace
            ? "This login isn't part of a Mastore workspace. If someone invited you, open their invitation email first."
            : state.message}
        </Text>
      </View>
      {noWorkspace ? null : (
        <Button
          label="Try again"
          busy={busy}
          onPress={async () => {
            setBusy(true);
            await reload();
            setBusy(false);
          }}
        />
      )}
      <Button tone="tertiary" label="Sign out" onPress={signOut} />
    </Screen>
  );
}

const styles = StyleSheet.create({ head: { gap: 8, marginTop: 24, marginBottom: 8 } });
