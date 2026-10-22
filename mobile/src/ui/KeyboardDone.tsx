import { InputAccessoryView, Keyboard, Platform, Pressable, StyleSheet, View } from "react-native";
import { colour, space, TOUCH } from "../theme/tokens";
import { Text } from "./Text";

/**
 * iPhone's number pads have no return key: this puts a Done bar above them, so the keyboard can always
 * be put away and nothing under it stays out of reach. Pass the same id as the input's
 * `inputAccessoryViewID`. Android's number pad has its own Done key, so nothing is drawn there.
 */
export function KeyboardDone({ id }: { id: string }) {
  if (Platform.OS !== "ios") return null;
  return (
    <InputAccessoryView nativeID={id}>
      <View style={styles.bar}>
        <Pressable accessibilityRole="button" onPress={() => Keyboard.dismiss()} hitSlop={8} style={styles.done}>
          <Text variant="bodyStrong">Done</Text>
        </Pressable>
      </View>
    </InputAccessoryView>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    justifyContent: "flex-end",
    backgroundColor: colour.sunk,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colour.lineStrong,
    paddingHorizontal: space.l,
  },
  done: { minHeight: TOUCH, justifyContent: "center", paddingHorizontal: space.s },
});
