import { Card, Screen } from "./primitives";
import { Text } from "./Text";

/** A tab whose screen is built in a later stage. Only in test builds; never in a store build. */
export function Placeholder({ title }: { title: string }) {
  return (
    <Screen tabBar>
      <Text variant="largeTitle" accessibilityRole="header">
        {title}
      </Text>
      <Card>
        <Text tone="ink2">
          This screen arrives in a later test build. Everything here works on mastorehq.com meanwhile.
        </Text>
      </Card>
    </Screen>
  );
}
