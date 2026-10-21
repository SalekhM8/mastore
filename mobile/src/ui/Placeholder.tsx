import { Screen, Skeleton } from "./primitives";
import { Text } from "./Text";

/** Stage 0 only: a tab whose screen is built in a later stage. Never ships to a store build. */
export function Placeholder({ title }: { title: string }) {
  return (
    <Screen tabBar>
      <Text variant="largeTitle" accessibilityRole="header">
        {title}
      </Text>
      <Skeleton height={96} r={20} />
      <Skeleton height={96} r={20} />
    </Screen>
  );
}
