import { gunzipSync } from "node:zlib";
import type { NormalisedInbound, PushResult } from "@/domain/channels/types";
import { type AmazonConfig, UK_MARKETPLACE_ID } from "./config";
import { apiHeaders, apiUrl, classify, exchange, fetcher } from "./http";

/**
 * Amazon seller-fulfilled returns come only as a report (Reports API 2021-06-30,
 * GET_FLAT_FILE_RETURNS_DATA_BY_RETURN_DATE, role Inventory and Order Tracking). Amazon builds it over
 * minutes, so it is requested on one poll and collected on a later one. Each row names the order and
 * the order item, the same ids the sale was recorded under, so a return finds its product the way the
 * sale did. Rejected or cancelled return requests are skipped.
 */

export const RETURNS_REPORT = "GET_FLAT_FILE_RETURNS_DATA_BY_RETURN_DATE";

export async function requestReturnsReport(
  cfg: AmazonConfig,
  token: string,
  sinceIso: string,
): Promise<PushResult<{ reportId: string }>> {
  const res = await exchange(cfg, apiUrl(cfg, "/reports/2021-06-30/reports"), {
    method: "POST",
    headers: apiHeaders(token),
    body: JSON.stringify({ reportType: RETURNS_REPORT, marketplaceIds: [UK_MARKETPLACE_ID], dataStartTime: sinceIso }),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "returns report request");
  const id = (x.json as { reportId?: unknown } | undefined)?.reportId;
  if (typeof id !== "string" || !id) {
    return { kind: "terminal", code: "amazon.report.shape", messageForSeller: "Amazon did not return a report id." };
  }
  return { kind: "ok", value: { reportId: id } };
}

export type ReportState = { state: "pending" } | { state: "failed" } | { state: "done"; items: NormalisedInbound[] };

export async function collectReturnsReport(
  cfg: AmazonConfig,
  token: string,
  reportId: string,
): Promise<PushResult<ReportState>> {
  const res = await exchange(cfg, apiUrl(cfg, `/reports/2021-06-30/reports/${encodeURIComponent(reportId)}`), {
    method: "GET",
    headers: apiHeaders(token),
  });
  if (res.kind !== "ok") return res;
  if (res.value.status < 200 || res.value.status >= 300) return classify(res.value, "returns report status");
  const report = (res.value.json ?? {}) as { processingStatus?: string; reportDocumentId?: string };
  switch (report.processingStatus) {
    case "IN_QUEUE":
    case "IN_PROGRESS":
      return { kind: "ok", value: { state: "pending" } };
    case "CANCELLED":
      // Amazon cancels a report that has no data: no returns in the window.
      return { kind: "ok", value: { state: "done", items: [] } };
    case "DONE":
      break;
    default:
      return { kind: "ok", value: { state: "failed" } };
  }
  if (!report.reportDocumentId) return { kind: "ok", value: { state: "done", items: [] } };
  const doc = await exchange(
    cfg,
    apiUrl(cfg, `/reports/2021-06-30/documents/${encodeURIComponent(report.reportDocumentId)}`),
    { method: "GET", headers: apiHeaders(token) },
  );
  if (doc.kind !== "ok") return doc;
  if (doc.value.status < 200 || doc.value.status >= 300) return classify(doc.value, "returns report document");
  const meta = (doc.value.json ?? {}) as { url?: string; compressionAlgorithm?: string };
  if (!meta.url) {
    return { kind: "terminal", code: "amazon.report.shape", messageForSeller: "Amazon returned no report file." };
  }
  let bytes: Buffer;
  try {
    // A pre-signed download link: no Amazon token goes with it.
    const file = await fetcher(cfg)(meta.url, { method: "GET" });
    if (!file.ok) return { kind: "retryable", message: `Amazon report download returned ${file.status}` };
    bytes = Buffer.from(await file.arrayBuffer());
  } catch (e) {
    return {
      kind: "retryable",
      message: `Amazon report download failed: ${e instanceof Error ? e.message : "network"}`,
    };
  }
  const text = (meta.compressionAlgorithm === "GZIP" ? gunzipSync(bytes) : bytes).toString("utf8");
  return { kind: "ok", value: { state: "done", items: parseReturnsReport(text) } };
}

const SKIPPED_STATUS = /reject|cancel/i;

/** Tab-separated, one header row. Columns are found by name, so column order does not matter. */
export function parseReturnsReport(text: string): NormalisedInbound[] {
  const lines = text
    .replace(/^﻿/, "")
    .split(/\r?\n/)
    .filter((l) => l.trim() !== "");
  const header = lines[0]?.split("\t").map((h) => h.trim().toLowerCase());
  if (!header) return [];
  const col = (name: string) => header.indexOf(name);
  const iOrder = col("order id");
  const iItem = col("order item id");
  const iQty = col("return quantity");
  const iStatus = col("return request status");
  const iReason = col("return reason");
  const iDate = col("return request date");
  if (iOrder < 0 || iItem < 0) return [];
  const out: NormalisedInbound[] = [];
  for (const line of lines.slice(1)) {
    const f = line.split("\t").map((v) => v.trim());
    const orderId = f[iOrder];
    const itemId = f[iItem];
    if (!orderId || !itemId) continue;
    if (SKIPPED_STATUS.test(f[iStatus] ?? "")) continue;
    const qty = Number.parseInt(f[iQty] ?? "1", 10);
    const parsedDate = Date.parse(f[iDate] ?? "");
    const reason = f[iReason];
    out.push({
      type: "return",
      externalOrderId: orderId,
      externalLineId: itemId,
      quantity: Number.isFinite(qty) && qty > 0 ? qty : 1,
      occurredAt: Number.isNaN(parsedDate) ? new Date().toISOString() : new Date(parsedDate).toISOString(),
      ...(reason ? { reason: reason.replace(/_/g, " ").toLowerCase() } : {}),
    });
  }
  return out;
}
