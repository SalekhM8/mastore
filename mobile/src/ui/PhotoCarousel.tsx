import { Image } from "expo-image";
import { useState } from "react";
import { FlatList, StyleSheet, useWindowDimensions, View } from "react-native";
import { colour, radius, space } from "../theme/tokens";
import { Text } from "./Text";

/** The product's photos, one at a time, swiped sideways, with where you are ("2 of 5"). */
export function PhotoCarousel({ photos, title }: { photos: string[]; title: string }) {
  const { width } = useWindowDimensions();
  const size = width - space.xl * 2;
  const [index, setIndex] = useState(0);
  if (photos.length === 0) return null;
  return (
    <View style={styles.wrap}>
      {/* Pages are exactly the frame's width; the border is drawn over them so it takes none of it. */}
      <View style={[styles.frame, { width: size, height: size }]}>
        <FlatList
          data={photos}
          keyExtractor={(uri, i) => `${i}-${uri}`}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          style={{ width: size, height: size }}
          getItemLayout={(_d, i) => ({ length: size, offset: size * i, index: i })}
          onMomentumScrollEnd={(e) => setIndex(Math.round(e.nativeEvent.contentOffset.x / size))}
          renderItem={({ item, index: i }) => (
            <Image
              source={item}
              style={{ width: size, height: size }}
              contentFit="contain"
              transition={150}
              accessibilityLabel={`${title}, photo ${i + 1} of ${photos.length}`}
              accessible
            />
          )}
        />
        <View pointerEvents="none" style={styles.border} />
      </View>
      {photos.length > 1 ? (
        <View style={styles.dots} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {/* Past a handful, dots stop meaning anything: the count alone. */}
          {photos.length <= 8
            ? photos.map((uri, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a dot is a position, and the same photo can appear twice
                <View key={`${i}-${uri}`} style={[styles.dot, i === index ? styles.dotOn : null]} />
              ))
            : null}
          <Text variant="caption" tone="ink2" style={styles.count}>
            {index + 1} of {photos.length}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: space.s },
  frame: { borderRadius: radius.card, overflow: "hidden", backgroundColor: colour.sunk },
  border: {
    ...StyleSheet.absoluteFill,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth * 2,
    borderColor: colour.line,
  },
  dots: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colour.ink4 },
  dotOn: { width: 16, backgroundColor: colour.orange600 },
  count: { marginLeft: space.s },
});
