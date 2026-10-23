import type { ProductResponse } from "@contract/app-v1";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { useAction } from "../../../lib/action";
import { setFlash } from "../../../lib/flash";
import { useScreen } from "../../../lib/useScreen";
import { Button } from "../../../ui/Button";
import { Notice, Skeleton } from "../../../ui/primitives";
import { Sheet } from "../../../ui/Sheet";
import { Text } from "../../../ui/Text";

/** Remove a product, confirmed first (the web's tick box). Restorable from Removed for 30 days. */
export default function RemoveProduct() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const screen = useScreen<ProductResponse>(`products/${id}`);
  const action = useAction();
  const [error, setError] = useState<string | null>(null);
  return (
    <Sheet title="Remove product">
      {screen.status === "loading" ? <Skeleton height={140} /> : null}
      {screen.status === "error" ? <Notice kind="error">{screen.error.message}</Notice> : null}
      {screen.status === "ready" ? (
        <>
          <Text variant="bodyStrong" numberOfLines={2}>
            {screen.data.title}
          </Text>
          <Text>
            End this item everywhere Mastore keeps it in sync and remove it from your products. A listing Mastore
            doesn't sync (imported but not checked, or on a disconnected marketplace) stays live: end it on that
            marketplace. You can restore the product from Removed for 30 days.
          </Text>
          {error ? <Notice kind="error">{error}</Notice> : null}
          <Button
            tone="danger"
            label="Remove product"
            busy={action.busy}
            onPress={async () => {
              setError(null);
              const r = await action.run(`products/${id}/remove`, { confirm: true });
              if (!r.ok) {
                setError(r.error);
                return;
              }
              // As the web: back to Products, which says what happened.
              setFlash("products", { kind: "ok", text: r.notice });
              router.dismissTo("/products");
            }}
          />
          <Button tone="plain" label="Keep it" onPress={() => router.back()} />
        </>
      ) : null}
    </Sheet>
  );
}
