import { env } from "./env";
import { withContext } from "./log";

export interface EmailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

export type SendResult = { ok: true; id: string } | { ok: false; reason: "not_configured" | "rejected" | "network" };

/**
 * Sends one email through Resend's HTTP API. The address and body are never logged (buyer and
 * seller PII rule); failures log the status code only.
 */
export async function sendEmail(msg: EmailMessage, fetchImpl: typeof fetch = fetch): Promise<SendResult> {
  const e = env();
  const log = withContext({ channel: "email" });
  if (!e.RESEND_API_KEY) {
    log.info({ subject: msg.subject }, "email skipped: RESEND_API_KEY not set");
    return { ok: false, reason: "not_configured" };
  }
  try {
    const res = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${e.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: e.EMAIL_FROM,
        to: [msg.to],
        subject: msg.subject,
        text: msg.text,
        html: msg.html,
        ...(e.EMAIL_REPLY_TO ? { reply_to: e.EMAIL_REPLY_TO } : {}),
      }),
    });
    if (!res.ok) {
      log.warn({ status: res.status }, "email rejected by Resend");
      return { ok: false, reason: "rejected" };
    }
    const body = (await res.json()) as { id?: string };
    return { ok: true, id: body.id ?? "" };
  } catch (err) {
    log.warn({ err: err instanceof Error ? err.message : "unknown" }, "email send failed");
    return { ok: false, reason: "network" };
  }
}
