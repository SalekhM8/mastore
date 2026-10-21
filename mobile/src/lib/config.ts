/**
 * Public settings, set per build in eas.json and locally in .env.local. Nothing secret lives in the
 * app: the Supabase anon key is public by design and every request is checked on the server.
 */
function required(name: string, value: string | undefined): string {
  if (!value) throw new Error(`${name} is not set. See mobile/README.md.`);
  return value;
}

export const config = {
  supabaseUrl: required("EXPO_PUBLIC_SUPABASE_URL", process.env.EXPO_PUBLIC_SUPABASE_URL),
  supabaseAnonKey: required("EXPO_PUBLIC_SUPABASE_ANON_KEY", process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY),
  /** The Mastore web app that serves /api/app/v1. */
  apiUrl: required("EXPO_PUBLIC_API_URL", process.env.EXPO_PUBLIC_API_URL).replace(/\/$/, ""),
};
