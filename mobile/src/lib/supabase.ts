import { createClient, type SupportedStorage } from "@supabase/supabase-js";
import { File, Paths } from "expo-file-system";
import * as SecureStore from "expo-secure-store";
import { AppState, Platform } from "react-native";
import { config } from "./config";

/** Where Supabase keeps the session. Named here so the app can tell "signed in but offline" from "signed out". */
export const AUTH_KEY = "mastore.auth";

/**
 * The sign-in session lives in the Keychain (iOS) and Keystore (Android), never in plain storage.
 * Some iOS versions refuse values over about 2 KB, and a session is bigger, so it is stored in
 * chunks. Writes are made safe for sign-out racing a token refresh:
 * - one operation at a time per key (a queue), so a delete cannot interleave with a write;
 * - each write goes to fresh chunk names, and only then the pointer moves, so a half-written
 *   session is never read.
 * A Keystore key can be invalidated by the phone (a lock-screen change on Android): reading then
 * fails, and the stored session is cleared so the seller simply signs in again.
 */
const CHUNK = 1800;
const queue = new Map<string, Promise<unknown>>();

function serial<T>(key: string, op: () => Promise<T>): Promise<T> {
  const run = (queue.get(key) ?? Promise.resolve()).then(op, op);
  queue.set(
    key,
    run.catch(() => {}),
  );
  return run;
}

/** Pointer format: "<version>:<count>". */
function parsePointer(p: string | null): { version: string; count: number } | null {
  const m = p ? /^([a-z0-9]+):(\d+)$/.exec(p) : null;
  return m ? { version: m[1], count: Number(m[2]) } : null;
}

async function deleteChunks(key: string, version: string, count: number): Promise<void> {
  for (let i = 0; i < count; i++) await SecureStore.deleteItemAsync(`${key}.${version}.${i}`).catch(() => {});
}

async function wipe(key: string): Promise<void> {
  const pointer = parsePointer(await SecureStore.getItemAsync(`${key}.p`).catch(() => null));
  await SecureStore.deleteItemAsync(`${key}.p`).catch(() => {});
  if (pointer) await deleteChunks(key, pointer.version, pointer.count);
}

export const secureStorage: SupportedStorage = {
  getItem: (key) =>
    serial(key, async () => {
      try {
        const pointer = parsePointer(await SecureStore.getItemAsync(`${key}.p`));
        if (!pointer) return null;
        const parts: string[] = [];
        for (let i = 0; i < pointer.count; i++) {
          const part = await SecureStore.getItemAsync(`${key}.${pointer.version}.${i}`);
          if (part === null) return null;
          parts.push(part);
        }
        return parts.join("");
      } catch {
        await wipe(key);
        return null;
      }
    }),
  setItem: (key, value) =>
    serial(key, async () => {
      const old = parsePointer(await SecureStore.getItemAsync(`${key}.p`).catch(() => null));
      const version = Date.now().toString(36);
      const count = Math.ceil(value.length / CHUNK);
      for (let i = 0; i < count; i++) {
        await SecureStore.setItemAsync(`${key}.${version}.${i}`, value.slice(i * CHUNK, (i + 1) * CHUNK));
      }
      await SecureStore.setItemAsync(`${key}.p`, `${version}:${count}`);
      if (old && old.version !== version) await deleteChunks(key, old.version, old.count);
    }),
  removeItem: (key) => serial(key, () => wipe(key)),
};

/**
 * The iOS Keychain survives deleting the app, so a reinstall would sign straight back in. A marker
 * file in the app's own storage (which deleting the app does remove) tells a fresh install apart,
 * and a fresh install starts signed out.
 */
export async function forgetPreviousInstall(keys: readonly string[]): Promise<void> {
  if (Platform.OS === "web") return;
  const marker = new File(Paths.document, "installed");
  if (marker.exists) return;
  for (const key of keys) await secureStorage.removeItem(key);
  marker.create();
}

export const supabase = createClient(config.supabaseUrl, config.supabaseAnonKey, {
  auth: {
    storage: Platform.OS === "web" ? undefined : secureStorage,
    storageKey: AUTH_KEY,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
});

// Refresh the session only while the app is in front, as Supabase recommends for phones.
if (Platform.OS !== "web") {
  AppState.addEventListener("change", (state) => {
    if (state === "active") supabase.auth.startAutoRefresh();
    else supabase.auth.stopAutoRefresh();
  });
}
