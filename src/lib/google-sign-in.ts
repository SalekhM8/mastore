/**
 * Whether Google sign-in is switched on in Supabase (Authentication > Sign In / Providers > Google).
 * The button shows only when it is, so the pages never offer a way in that does not work.
 * Read from Supabase's public settings and cached for five minutes.
 */
export async function googleSignInEnabled(): Promise<boolean> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return false;
  try {
    const res = await fetch(`${url}/auth/v1/settings`, { headers: { apikey: key }, next: { revalidate: 300 } });
    if (!res.ok) return false;
    const body = (await res.json()) as { external?: { google?: boolean } };
    return body.external?.google === true;
  } catch {
    return false;
  }
}

/** Carries the ?src= tag across the Google round trip, where sign-up metadata cannot ride along. */
export const SIGNUP_SOURCE_COOKIE = "mastore_src";
