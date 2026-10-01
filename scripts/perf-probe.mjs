// Measures production page times as a signed-in test user. Creates the user once (admin API),
// signs in, and sends the session cookie in the shape @supabase/ssr expects.
import { createClient } from "@supabase/supabase-js";

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const EMAIL = "perf-test@mastorehq.com";
const PASSWORD = process.env.PERF_PASSWORD;
const BASE = process.env.PERF_BASE ?? "https://mastorehq.com";
const ref = new globalThis.URL(URL).hostname.split(".")[0];

const noRt = { realtime: { transport: class {} } };
const admin = createClient(URL, SERVICE, { auth: { persistSession: false }, ...noRt });
const { data: list } = await admin.auth.admin.listUsers({ perPage: 200 });
let user = list.users.find((u) => u.email === EMAIL);
if (!user) {
  const { data, error } = await admin.auth.admin.createUser({ email: EMAIL, password: PASSWORD, email_confirm: true });
  if (error) throw error;
  user = data.user;
  console.log("created perf user");
}
const anon = createClient(URL, ANON, { auth: { persistSession: false }, ...noRt });
const { data: signed, error: signErr } = await anon.auth.signInWithPassword({ email: EMAIL, password: PASSWORD });
if (signErr) throw signErr;
const session = signed.session;
// Ensure a workspace exists (RLS, as the user).
const asUser = createClient(URL, ANON, { global: { headers: { Authorization: `Bearer ${session.access_token}` } }, auth: { persistSession: false }, ...noRt });
const { data: ws } = await asUser.from("workspaces").select("id").limit(1);
if (!ws?.length) {
  const { error } = await asUser.rpc("create_workspace", { p_name: "Perf test", p_slug: `perf-${Date.now()}` });
  if (error) throw error;
  console.log("created perf workspace");
}
const raw = JSON.stringify(session);
const encoded = "base64-" + Buffer.from(raw).toString("base64url");
// @supabase/ssr chunks cookies over ~3180 chars.
const CHUNK = 3180;
const cookies = [];
if (encoded.length <= CHUNK) cookies.push(`sb-${ref}-auth-token=${encoded}`);
else for (let i = 0, n = 0; i < encoded.length; i += CHUNK, n++) cookies.push(`sb-${ref}-auth-token.${n}=${encoded.slice(i, i + CHUNK)}`);
const cookie = cookies.join("; ");

const pages = ["/app", "/app/channels", "/app/catalogue", "/app/sync", "/app/billing"];
const rounds = Number(process.env.PERF_ROUNDS ?? 3);
for (const p of pages) {
  const times = [];
  for (let i = 0; i < rounds; i++) {
    const t0 = performance.now();
    const res = await fetch(BASE + p, { headers: { cookie }, redirect: "manual" });
    await res.text();
    times.push({ ms: Math.round(performance.now() - t0), status: res.status, loc: res.headers.get("location") ?? "" });
  }
  console.log(p.padEnd(16), times.map((t) => `${t.ms}ms/${t.status}${t.loc ? "→" + t.loc : ""}`).join("  "));
}
