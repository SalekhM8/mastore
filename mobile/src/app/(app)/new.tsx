import type { CreateProductRequest } from "@contract/app-v1";
import { router, useLocalSearchParams } from "expo-router";
import { useMemo, useState } from "react";
import { ApiError, api } from "../../lib/api";
import { setFlash } from "../../lib/flash";
import { draftFolder } from "../../lib/photos";
import { useMe } from "../../lib/session";
import { EMPTY, fieldsOf, ProductForm } from "../../ui/ProductForm";

/**
 * New product, one question per screen. A scan that found nothing in the catalogue opens this with
 * the barcode, and an ISBN's title when a connected shop could look it up.
 */
export default function NewProduct() {
  const me = useMe();
  const { barcode, title, sku, note } = useLocalSearchParams<{
    barcode?: string;
    title?: string;
    sku?: string;
    note?: string;
  }>();
  const folder = useMemo(() => draftFolder(), []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <ProductForm
      mode="new"
      initial={{ ...EMPTY, barcode: barcode ?? "", sku: sku ?? "", title: (title ?? "").slice(0, 80) }}
      note={note ?? null}
      workspaceId={me.workspace.id}
      folder={folder}
      busy={busy}
      error={error}
      onCancel={() => router.back()}
      onSubmit={async (d) => {
        setError(null);
        setBusy(true);
        const body: CreateProductRequest = { ...fieldsOf(d), quantity: d.quantity, sku: d.sku.trim() };
        try {
          const r = await api<{ productId: string }>("products", { method: "POST", body });
          setFlash(`product:${r.productId}`, {
            kind: "ok",
            text: "Added to your products. Choose where to sell it under Sell on.",
          });
          router.replace(`/product/${r.productId}`);
        } catch (e) {
          setError(e instanceof ApiError ? e.message : "Mastore couldn't add it just now. Please try again.");
        } finally {
          setBusy(false);
        }
      }}
    />
  );
}
