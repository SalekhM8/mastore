import { Directory, File, Paths } from "expo-file-system";
import { Platform } from "react-native";

/**
 * The last data each screen showed, kept on the phone so it can be shown offline, read-only, with
 * when it was from (docs/mobile-app.md section 2, "Offline"). Per workspace and screen, in the app's
 * own cache folder; wiped at sign-out. Never holds anything a screen didn't already show.
 */
const dir = () => new Directory(Paths.cache, "screens");

function fileFor(workspaceId: string, path: string): File {
  const name = `${workspaceId}-${path}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 180);
  return new File(dir(), `${name}.json`);
}

export interface Cached<T> {
  data: T;
  /** When it was fetched, ms since 1970. */
  at: number;
}

export function saveCache<T>(workspaceId: string, path: string, data: T): void {
  if (Platform.OS === "web") return;
  try {
    const d = dir();
    if (!d.exists) d.create({ intermediates: true });
    const f = fileFor(workspaceId, path);
    if (f.exists) f.delete();
    f.create();
    f.write(JSON.stringify({ data, at: Date.now() }));
  } catch {
    // A full disk or the like: the screen just has nothing to show offline.
  }
}

export function readCache<T>(workspaceId: string, path: string): Cached<T> | null {
  if (Platform.OS === "web") return null;
  try {
    const f = fileFor(workspaceId, path);
    return f.exists ? (JSON.parse(f.textSync()) as Cached<T>) : null;
  } catch {
    return null;
  }
}

export async function forgetCache(): Promise<void> {
  if (Platform.OS === "web") return;
  try {
    const d = dir();
    if (d.exists) d.delete();
  } catch {
    // Nothing to forget.
  }
}
