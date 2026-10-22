import type { ReactNode } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { space } from "../theme/tokens";
import { Text } from "./Text";

/**
 * A sheet's content: a title, then whatever it asks. A short sheet is sized to this by the stack
 * (fitToContents), which needs a definite height: a plain view, never flex or a scroll view (Expo's
 * docs). A sheet whose length depends on the seller's data (`scroll`) has fixed heights and scrolls.
 */
export function Sheet({ title, children, scroll = false }: { title: string; children: ReactNode; scroll?: boolean }) {
  const insets = useSafeAreaInsets();
  const body = [styles.body, { paddingBottom: insets.bottom + space.xl }];
  const content = (
    <>
      <Text variant="title" accessibilityRole="header">
        {title}
      </Text>
      {children}
    </>
  );
  return scroll ? (
    <ScrollView
      style={styles.fill}
      contentContainerStyle={body}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
      keyboardDismissMode="interactive"
    >
      {content}
    </ScrollView>
  ) : (
    <View style={body}>{content}</View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  body: { paddingTop: space.xxl, paddingHorizontal: space.xl, gap: space.l },
});
