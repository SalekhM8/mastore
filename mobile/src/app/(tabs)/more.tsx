import { StyleSheet, View } from "react-native";
import { useMe, useSession } from "../../lib/session";
import { Button } from "../../ui/Button";
import { Card, Screen } from "../../ui/primitives";
import { Text } from "../../ui/Text";

export default function More() {
  const me = useMe();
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
      <Button tone="tertiary" label="Sign out" onPress={signOut} />
    </Screen>
  );
}

const styles = StyleSheet.create({ row: { gap: 2 } });
