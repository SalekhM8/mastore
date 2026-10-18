/**
 * The visitor's cookie choice. Ad pixels load only after "accept" (UK PECR). The choice itself is
 * stored in a strictly necessary cookie so the banner does not come back on every page.
 */
export const CONSENT_COOKIE = "mastore_consent";
export const CONSENT_EVENT = "mastore:consent";

export type Consent = "granted" | "denied" | null;

export function readConsent(): Consent {
  if (typeof document === "undefined") return null;
  const m = document.cookie.match(/(?:^|;\s*)mastore_consent=(granted|denied)/);
  return (m?.[1] as Consent) ?? null;
}

export function writeConsent(value: "granted" | "denied"): void {
  const maxAge = 60 * 60 * 24 * 180;
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  // biome-ignore lint/suspicious/noDocumentCookie: the Cookie Store API is missing from older Safari, which many sellers use.
  document.cookie = `${CONSENT_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; SameSite=Lax${secure}`;
  window.dispatchEvent(new CustomEvent(CONSENT_EVENT, { detail: value }));
}
