import * as Crypto from "expo-crypto";
import { File } from "expo-file-system";
import * as ImageManipulator from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { Platform } from "react-native";
import { supabase } from "./supabase";

/**
 * Product photos, as the web's PhotoPicker: longest side at most 2000 points, JPEG at 0.86, uploaded
 * straight to the "product-photos" bucket with the seller's own session under
 * `<workspace>/<folder>/<uuid>.jpg` (the bucket's policy only lets a member write their own
 * workspace's folder). The product keeps the public URL.
 */
const BUCKET = "product-photos";
const MAX_SIDE = 2000;
export const MAX_PHOTOS = 24;

export type PickResult =
  | { kind: "picked"; uris: string[] }
  | { kind: "cancelled" }
  | { kind: "denied"; message: string };

/** Take one photo, or choose several from the library (in the order tapped, where the phone supports it). */
export async function pickPhotos(from: "camera" | "library", room: number): Promise<PickResult> {
  if (from === "camera") {
    const p = await ImagePicker.requestCameraPermissionsAsync();
    if (!p.granted) {
      return { kind: "denied", message: "Mastore can't use the camera. Allow it in Settings, then try again." };
    }
    const r = await ImagePicker.launchCameraAsync({ mediaTypes: "images", quality: 1 });
    return r.canceled ? { kind: "cancelled" } : { kind: "picked", uris: r.assets.map((a) => a.uri) };
  }
  const p = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!p.granted) {
    return { kind: "denied", message: "Mastore can't see your photos. Allow it in Settings, then try again." };
  }
  const r = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: "images",
    allowsMultipleSelection: true,
    selectionLimit: Math.max(1, room),
    orderedSelection: true,
    quality: 1,
  });
  return r.canceled ? { kind: "cancelled" } : { kind: "picked", uris: r.assets.slice(0, room).map((a) => a.uri) };
}

/** Resize, re-encode and upload one photo. Returns its public URL. */
export async function uploadPhoto(uri: string, workspaceId: string, folder: string): Promise<string> {
  const ctx = ImageManipulator.ImageManipulator.manipulate(uri);
  const original = await ctx.renderAsync();
  const { width, height } = original;
  if (Math.max(width, height) > MAX_SIDE) {
    ctx.resize(width >= height ? { width: MAX_SIDE } : { height: MAX_SIDE });
  }
  const image = await ctx.renderAsync();
  const saved = await image.saveAsync({ format: ImageManipulator.SaveFormat.JPEG, compress: 0.86 });
  const bytes =
    Platform.OS === "web" ? await (await fetch(saved.uri)).arrayBuffer() : await new File(saved.uri).arrayBuffer();
  const path = `${workspaceId}/${folder}/${Crypto.randomUUID()}.jpg`;
  const { error } = await supabase.storage
    .from(BUCKET)
    .upload(path, bytes, { contentType: "image/jpeg", cacheControl: "31536000", upsert: false });
  if (error) throw new Error("upload");
  return supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
}

/** A new product's photos go in their own folder until it exists, as on the web. */
export function draftFolder(): string {
  return `new-${Crypto.randomUUID()}`;
}
