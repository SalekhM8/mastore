/**
 * The ?src= tag on ad and bio links (e.g. tt-mastore, ig-salekh). Pure. A tag is short, lower case
 * letters, digits and dashes only, so nothing personal or injected can ride along.
 */
export function cleanSource(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9-]{0,31}$/.test(s) ? s : null;
}

/** Sites a seller plausibly arrives from, by the end of the referring host. First match wins. */
const REFERRERS: readonly (readonly [string, string])[] = [
  ["instagram.com", "ref-instagram"],
  ["facebook.com", "ref-facebook"],
  ["fb.com", "ref-facebook"],
  ["tiktok.com", "ref-tiktok"],
  ["t.co", "ref-x"],
  ["x.com", "ref-x"],
  ["twitter.com", "ref-x"],
  ["chatgpt.com", "ref-chatgpt"],
  ["openai.com", "ref-chatgpt"],
  ["claude.ai", "ref-claude"],
  ["perplexity.ai", "ref-perplexity"],
  ["bing.com", "ref-bing"],
  ["duckduckgo.com", "ref-duckduckgo"],
  ["youtube.com", "ref-youtube"],
  ["linkedin.com", "ref-linkedin"],
  ["reddit.com", "ref-reddit"],
  ["whatsapp.com", "ref-whatsapp"],
  ["etsy.com", "ref-etsy"],
  ["ebay.co.uk", "ref-ebay"],
  ["ebay.com", "ref-ebay"],
];

export interface Visit {
  /** The landing page address, query string included. */
  readonly url: string;
  /** document.referrer: empty when the browser or app sends none. */
  readonly referrer: string;
}

/**
 * Where a first visit came from, as one tag. Our own ?src= wins; then utm_source; then an ad click
 * id; then the site that linked here. Null means nothing said: a typed address, or an app that sends
 * no referrer (WhatsApp and most messaging apps), which only a tagged link can tell apart. Pure.
 */
export function sourceOfVisit(v: Visit): string | null {
  let here: URL;
  try {
    here = new URL(v.url);
  } catch {
    return null;
  }
  const q = here.searchParams;
  const tagged = cleanSource(q.get("src"));
  if (tagged) return tagged;
  const utm = q
    .get("utm_source")
    ?.trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (utm) return cleanSource(`utm-${utm}`.slice(0, 32));
  if (q.has("fbclid")) return "meta-click";
  if (q.has("ttclid")) return "tiktok-click";
  if (q.has("gclid")) return "google-ad";
  let host: string;
  try {
    host = new URL(v.referrer).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
  if (!host || host === here.hostname.replace(/^www\./, "")) return null;
  for (const [end, tag] of REFERRERS) if (host === end || host.endsWith(`.${end}`)) return tag;
  if (/(^|\.)google\.[a-z.]+$/.test(host)) return "ref-google";
  return cleanSource(`ref-${host.replace(/[^a-z0-9]+/g, "-")}`.slice(0, 32).replace(/-+$/, ""));
}

/**
 * A page address safe to hand to an analytics tool: only the campaign tags survive in the query
 * string, so a message, token or email carried in another parameter never leaves the site. Pure.
 */
export function shareableUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url.split("?")[0] ?? url;
  }
  for (const k of [...u.searchParams.keys()]) {
    if (k !== "src" && !k.startsWith("utm_")) u.searchParams.delete(k);
  }
  u.hash = "";
  return u.toString();
}
