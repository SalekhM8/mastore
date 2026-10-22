import type { ProductResponse } from "@contract/app-v1";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { useAction } from "../../../lib/action";
import { setFlash } from "../../../lib/flash";
import { useScreen } from "../../../lib/useScreen";
import { Notice, Skeleton } from "../../../ui/primitives";
import { Sheet } from "../../../ui/Sheet";
import { StockStepper } from "../../../ui/StockStepper";
import { Text } from "../../../ui/Text";

/** Set stock from a swipe on the Products list: the product page's stepper, in a sheet. */
export default function SetStock() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const screen = useScreen<ProductResponse>(`products/${id}`);
  const action = useAction();
  const [error, setError] = useState<string | null>(null);
  return (
    <Sheet title="Set stock">
      {screen.status === "loading" ? <Skeleton height={180} /> : null}
      {screen.status === "error" ? <Notice kind="error">{screen.error.message}</Notice> : null}
      {screen.status === "ready" ? (
        <>
          <Text tone="ink2" numberOfLines={2}>
            {screen.data.title}
          </Text>
          {error ? <Notice kind="error">{error}</Notice> : null}
          <StockStepper
            onHand={screen.data.onHand}
            busy={action.busy}
            onSave={async (quantity) => {
              setError(null);
              const r = await action.run(`products/${id}/stock`, { quantity });
              if (!r.ok) {
                setError(r.error);
                return;
              }
              setFlash("products", { kind: "ok", text: `${screen.data.title}: ${r.notice}` });
              router.back();
            }}
          />
        </>
      ) : null}
    </Sheet>
  );
}
