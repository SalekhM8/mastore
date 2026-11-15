import type { PublishResponse } from "@/contract/app-v1";
import { publishNotice } from "@/domain/listings/sell-on";
import { body, isId } from "@/lib/app-api/actions";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { type ChannelAnswers, OperationError, publish } from "@/lib/operations/catalogue";

export const maxDuration = 60;

/**
 * Sell on's one button, as the web's publishEverywhere: saves every shop's category and answers,
 * then publishes to the ticked shops that are ready. "save" and "replan" save without publishing.
 */
export const POST = appRoute<{ id: string }>(async (req, ctx, { id }) => {
  if (!isId(id)) return appError("not_found");
  const b = await body(req);
  const intent = b?.intent;
  if (intent !== "publish" && intent !== "save" && intent !== "replan") return appError("invalid");
  const ticked = Array.isArray(b?.publish)
    ? b.publish.filter((x): x is string => typeof x === "string" && isId(x))
    : [];
  const answers = new Map<string, ChannelAnswers>();
  const raw = b?.answers && typeof b.answers === "object" ? (b.answers as Record<string, unknown>) : {};
  for (const [accountId, a] of Object.entries(raw)) {
    if (!isId(accountId) || !a || typeof a !== "object") continue;
    const { category, values } = a as { category?: unknown; values?: unknown };
    const entry: ChannelAnswers = { values: {} };
    if (category && typeof category === "object") {
      const c = category as { id?: unknown; name?: unknown };
      if (typeof c.id === "string" && typeof c.name === "string" && c.id.length <= 200 && c.name.length <= 300)
        entry.category = { id: c.id, name: c.name };
    }
    if (values && typeof values === "object") {
      for (const [k, v] of Object.entries(values as Record<string, unknown>)) {
        if (typeof v === "string" && v.trim() && k.length <= 200 && v.length <= 2000) entry.values[k] = v.trim();
      }
    }
    answers.set(accountId, entry);
  }
  try {
    const r = await publish(
      { workspaceId: ctx.workspace.id, userId: ctx.userId, via: "app" },
      id,
      intent === "publish" ? new Set(ticked) : new Set<string>(),
      answers,
    );
    if (intent !== "publish")
      return appJson<PublishResponse>({ notice: "Saved. Nothing was published.", ok: true, sent: 0 });
    const n = publishNotice(r);
    return appJson<PublishResponse>({ notice: n.text, ok: n.ok, sent: r.sent.length });
  } catch (e) {
    if (e instanceof OperationError) return appError("invalid", e.message);
    throw e;
  }
});

export const OPTIONS = appPreflight;
