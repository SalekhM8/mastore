"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { upsertConnectedAccount } from "@/db/channel-accounts";
import { logActivity } from "@/db/ops";
import type { CredentialBundle } from "@/domain/channels/types";
import { EVENTS, inngest } from "@/jobs/client";
import { getConnector } from "@/jobs/connectors";
import { canConnect } from "@/lib/launch";
import { withContext } from "@/lib/log";
import { requireWorkspace } from "@/lib/workspace";

const Form = z.object({
  sellerId: z
    .string()
    .trim()
    .regex(/^\d{1,12}$/, "Seller ID is a number"),
  consumerKey: z.string().trim().min(8).max(200),
  secretKey: z.string().trim().min(8).max(200),
});

function fail(message: string): never {
  redirect(`/connect/onbuy?error=${encodeURIComponent(message)}`);
}

/**
 * Token-style connect: the keys go straight into the encrypted bundle, OnBuy confirms the seller,
 * and import starts. Keys never appear in logs or in the redirect.
 */
export async function connectOnBuy(formData: FormData): Promise<void> {
  const { workspace, billing } = await requireWorkspace();
  if (!canConnect("onbuy", billing.exempt)) redirect("/app/channels");
  const parsed = Form.safeParse({
    sellerId: formData.get("sellerId"),
    consumerKey: formData.get("consumerKey"),
    secretKey: formData.get("secretKey"),
  });
  if (!parsed.success) fail("Enter the seller id, consumer key and secret key exactly as OnBuy shows them.");
  const connector = getConnector("onbuy");
  if (!connector) fail("OnBuy is not configured yet.");
  const log = withContext({ workspaceId: workspace.id, channel: "onbuy" });
  const bundle: CredentialBundle = {
    accessToken: "",
    scopes: [],
    extra: { consumerKey: parsed.data.consumerKey, secretKey: parsed.data.secretKey, sellerId: parsed.data.sellerId },
  };
  const identity = await connector.identify(bundle);
  if (identity.kind !== "ok") {
    log.warn({ kind: identity.kind }, "onbuy identify failed");
    fail(
      identity.kind === "auth_revoked"
        ? "OnBuy did not accept those keys. Check them on the API settings page and try again."
        : "OnBuy could not confirm that seller id with those keys.",
    );
  }
  const accountId = await upsertConnectedAccount({
    workspaceId: workspace.id,
    channel: "onbuy",
    externalAccountId: identity.value.externalAccountId,
    displayName: identity.value.displayName,
    marketplace: identity.value.marketplace,
    bundle,
  });
  await logActivity({
    workspaceId: workspace.id,
    channelAccountId: accountId,
    message: `OnBuy account ${identity.value.displayName} connected. Sync is off until you turn it on.`,
  });
  try {
    await inngest.send({
      name: EVENTS.accountConnected,
      data: { workspaceId: workspace.id, channel: "onbuy", channelAccountId: accountId },
    });
  } catch (e) {
    log.warn({ err: e }, "could not emit account.connected");
  }
  redirect(`/app/channels?notice=${encodeURIComponent(`OnBuy connected as ${identity.value.displayName}.`)}`);
}
