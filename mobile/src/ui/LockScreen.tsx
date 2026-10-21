import { Image } from "expo-image";
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import { useUnlock } from "../lib/biometric";
import { useSession } from "../lib/session";
import { colour, space } from "../theme/tokens";
import { Button } from "./Button";
import { Text } from "./Text";

/**
 * Covers the app until the seller unlocks it, and whenever it is out of front with the lock on.
 * Asks straight away when locked; the button asks again.
 */
export function LockScreen() {
  const unlock = useUnlock();
  const { signOut } = useSession();
  const show = unlock.covered;
  const { locked, unlock: ask } = unlock;
  useEffect(() => {
    if (locked) void ask();
  }, [locked, ask]);
  if (!show) return null;
  return (
    <View style={styles.cover} accessibilityViewIsModal>
      {/* Loading, or simply out of front: a plain cover, no prompt. */}
      {!unlock.locked || unlock.loading ? null : (
        <View style={styles.body}>
          <Image
            source={require("../../assets/mark.png")}
            style={styles.mark}
            contentFit="contain"
            accessible={false}
          />
          <Text variant="title" accessibilityRole="header">
            Mastore is locked
          </Text>
          <View style={styles.actions}>
            <Button label={`Unlock with ${unlock.kind ?? "Face ID"}`} onPress={() => void unlock.unlock()} />
            <Button tone="plain" label="Sign out" onPress={signOut} />
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  cover: { ...StyleSheet.absoluteFill, backgroundColor: colour.page, zIndex: 10 },
  body: { flex: 1, alignItems: "center", justifyContent: "center", gap: space.l, padding: space.xl },
  mark: { width: 84, height: 50 },
  actions: { alignSelf: "stretch", gap: space.s, marginTop: space.l },
});
