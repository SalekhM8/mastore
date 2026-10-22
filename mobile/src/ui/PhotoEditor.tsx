import { Image } from "expo-image";
import { useState } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { MAX_PHOTOS, pickPhotos, uploadPhoto } from "../lib/photos";
import { colour, radius, space } from "../theme/tokens";
import { Button } from "./Button";
import { IconChevron, IconClose } from "./icons";
import { Notice, Skeleton } from "./primitives";
import { Text } from "./Text";

/**
 * Photos, as the web's picker: take one or choose several, each resized and uploaded as it is added;
 * move one earlier or later; remove one. The first is the main photo every marketplace shows first.
 * Removing a photo takes it off the product only.
 */
export function PhotoEditor({
  photos,
  update,
  pending,
  onPending,
  workspaceId,
  folder,
}: {
  photos: string[];
  /** Changes the form's photos from their latest value: an upload finishing late never undoes a removal. */
  update: (fn: (photos: string[]) => string[]) => void;
  /** Uploads still running, counted by the form so they finish into it even if this question is left. */
  pending: number;
  onPending: (by: number) => void;
  workspaceId: string;
  folder: string;
}) {
  const { width } = useWindowDimensions();
  const size = Math.floor((width - space.xl * 2 - space.s * 2) / 3);
  const [error, setError] = useState<string | null>(null);

  const room = MAX_PHOTOS - photos.length - pending;
  const add = async (from: "camera" | "library") => {
    setError(null);
    const r = await pickPhotos(from, room);
    if (r.kind === "denied") setError(r.message);
    if (r.kind !== "picked") return;
    onPending(r.uris.length);
    let failed = 0;
    for (const uri of r.uris) {
      try {
        const url = await uploadPhoto(uri, workspaceId, folder);
        update((cur) => (cur.length < MAX_PHOTOS ? [...cur, url] : cur));
      } catch {
        failed++;
      } finally {
        onPending(-1);
      }
    }
    if (failed) {
      setError(
        `${failed} photo${failed === 1 ? "" : "s"} didn't upload. Check your connection and add ${failed === 1 ? "it" : "them"} again.`,
      );
    }
  };
  const move = (i: number, by: -1 | 1) =>
    update((cur) => {
      const next = [...cur];
      const j = i + by;
      if (j < 0 || j >= next.length) return cur;
      [next[i], next[j]] = [next[j] as string, next[i] as string];
      return next;
    });

  return (
    <View style={styles.wrap}>
      <Text variant="small" tone="ink2">
        Up to {MAX_PHOTOS}. The first is the main photo. eBay, Etsy, TikTok Shop and Depop need at least one.
      </Text>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <View style={styles.grid}>
        {photos.map((uri, i) => (
          <View key={uri} style={{ width: size, gap: 4 }}>
            <View style={[styles.tile, { width: size, height: size }]}>
              <Image source={uri} style={styles.fill} contentFit="cover" accessibilityLabel={`Photo ${i + 1}`} />
              {i === 0 ? (
                <View style={styles.main}>
                  <Text variant="caption">Main</Text>
                </View>
              ) : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Remove photo ${i + 1}`}
                onPress={() => update((cur) => cur.filter((u) => u !== uri))}
                // 28 points drawn, 44 to tap.
                hitSlop={8}
                style={styles.remove}
              >
                <IconClose size={16} color={colour.ink} />
              </Pressable>
            </View>
            <View style={styles.moves}>
              <MoveButton
                label={`Move photo ${i + 1} earlier`}
                dir="left"
                disabled={i === 0}
                onPress={() => move(i, -1)}
              />
              <MoveButton
                label={`Move photo ${i + 1} later`}
                dir="right"
                disabled={i === photos.length - 1}
                onPress={() => move(i, 1)}
              />
            </View>
          </View>
        ))}
        {Array.from({ length: pending }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: placeholders for uploads in progress have no identity
          <View key={`up-${i}`} style={{ width: size }} accessibilityLabel="Uploading a photo" accessible>
            <Skeleton width={size} height={size} r={radius.field} />
          </View>
        ))}
      </View>
      {room > 0 ? (
        <View style={styles.buttons}>
          <Button tone="secondary" label="Take a photo" onPress={() => void add("camera")} />
          <Button tone="tertiary" label="Choose from your photos" onPress={() => void add("library")} />
        </View>
      ) : (
        <Text variant="small" tone="ink2">
          That's the most a product can have.
        </Text>
      )}
    </View>
  );
}

function MoveButton({
  label,
  dir,
  disabled,
  onPress,
}: {
  label: string;
  dir: "left" | "right";
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.move, pressed ? styles.pressed : null]}
    >
      <IconChevron dir={dir} size={18} color={disabled ? colour.ink4 : colour.ink} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: space.m },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: space.s },
  tile: {
    borderRadius: radius.field,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: colour.line,
    backgroundColor: colour.sunk,
  },
  fill: { width: "100%", height: "100%" },
  main: {
    position: "absolute",
    left: 6,
    top: 6,
    backgroundColor: colour.surface,
    borderRadius: radius.chip,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  remove: {
    position: "absolute",
    right: 4,
    top: 4,
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: colour.surface,
    alignItems: "center",
    justifyContent: "center",
  },
  moves: { flexDirection: "row", gap: 4 },
  move: {
    flex: 1,
    minHeight: 44,
    borderRadius: radius.chip,
    borderWidth: 1,
    borderColor: colour.line,
    backgroundColor: colour.surface,
    alignItems: "center",
    justifyContent: "center",
  },
  pressed: { backgroundColor: colour.sunk },
  buttons: { gap: space.s },
});
