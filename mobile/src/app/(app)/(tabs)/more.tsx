import { useState } from "react";
import { StyleSheet, Switch, View } from "react-native";
import { useUnlock } from "../../../lib/biometric";
import { useMe, useSession } from "../../../lib/session";
import { colour, space } from "../../../theme/tokens";
import { Button } from "../../../ui/Button";
import { Card, Notice, Screen } from "../../../ui/primitives";
import { Text } from "../../../ui/Text";

/** More. Team, Account, Notifications and Help join it in stages 6 and 7. */
export default function More() {
  const me = useMe();
  const unlock = useUnlock();
  const [failed, setFailed] = useState(false);
  const { signOut, switchWorkspace } = useSession();
  const others = me.workspaces.filter((w) => w.id !== me.workspace.id);
  return (
    <Screen tabBar>
      <Text variant="largeTitle" accessibilityRole="header">
        More
      </Text>
      <Card>
        <View style={styles.row}>
          <Text variant="bodyStrong">{me.workspace.name}</Text>
          <Text variant="small" tone="ink2">
            {me.role === "owner" ? "Owner" : "Member"}
            {me.user.email ? ` · ${me.user.email}` : ""}
          </Text>
        </View>
        {others.map((w) => (
          <Button key={w.id} tone="tertiary" label={`Switch to ${w.name}`} onPress={() => switchWorkspace(w.id)} />
        ))}
      </Card>
      {unlock.kind ? (
        <Card>
          <View style={styles.switchRow}>
            <View style={styles.flex}>
              <Text variant="bodyStrong">Lock with {unlock.kind}</Text>
              <Text variant="small" tone="ink2">
                Asks when the app opens, and after 5 minutes away.
              </Text>
            </View>
            <Switch
              accessibilityLabel={`Lock with ${unlock.kind}`}
              value={unlock.on}
              onValueChange={async (v) => setFailed(!(await unlock.setOn(v)))}
              trackColor={{ true: colour.orange600, false: colour.lineStrong }}
              thumbColor={colour.white}
              ios_backgroundColor={colour.lineStrong}
            />
          </View>
          {failed ? <Notice kind="error">{unlock.kind} didn't confirm, so the lock is still off.</Notice> : null}
        </Card>
      ) : null}
      <Button tone="tertiary" label="Sign out" onPress={signOut} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: { gap: 2 },
  switchRow: { flexDirection: "row", alignItems: "center", gap: space.m },
  flex: { flex: 1 },
});
