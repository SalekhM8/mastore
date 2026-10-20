// Amazon puts Selling Partner notifications on an SQS queue; it cannot call a URL. This Lambda takes
// each message off the queue and posts its body, unchanged, to Mastore, signed with the shared secret:
// x-mastore-signature = hex(hmac_sha256(FORWARD_SECRET, body)). Mastore verifies it before anything else.
// A message Mastore does not accept is returned to the queue and retried; after 5 tries it moves to the
// failed queue for a look. Nothing here reads or logs the notification's contents.
import { createHmac } from "node:crypto";

const target = process.env.TARGET_URL;
const secret = process.env.FORWARD_SECRET;

export async function handler(event) {
  const failures = [];
  for (const record of event.Records ?? []) {
    try {
      const body = record.body;
      const res = await fetch(target, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-mastore-signature": createHmac("sha256", secret).update(body).digest("hex"),
        },
        body,
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        console.warn(JSON.stringify({ messageId: record.messageId, status: res.status }));
        failures.push({ itemIdentifier: record.messageId });
      }
    } catch (e) {
      console.warn(JSON.stringify({ messageId: record.messageId, error: e instanceof Error ? e.name : "error" }));
      failures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures: failures };
}
