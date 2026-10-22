import type { ProductResponse } from "@contract/app-v1";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { useAction } from "../../../lib/action";
import { setFlash } from "../../../lib/flash";
import { parsePounds } from "../../../lib/format";
import { useScreen } from "../../../lib/useScreen";
import { Button } from "../../../ui/Button";
import { KeyboardDone } from "../../../ui/KeyboardDone";
import { Field, Notice, Skeleton } from "../../../ui/primitives";
import { Sheet } from "../../../ui/Sheet";
import { Text } from "../../../ui/Text";

/**
 * This marketplace's own price (and title, except Amazon's, which belongs to Amazon's catalogue).
 * Only what the seller changed is sent, as on the web.
 */
export default function OwnPriceTitle() {
  const { id, listing } = useLocalSearchParams<{ id: string; listing: string }>();
  const screen = useScreen<ProductResponse>(`products/${id}`);
  const l = screen.status === "ready" ? screen.data.listedOn.find((x) => x.id === listing) : undefined;
  const action = useAction();
  const [price, setPrice] = useState("");
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [filled, setFilled] = useState(false);
  useEffect(() => {
    if (!l || filled) return;
    setPrice(l.priceMinor !== null ? (l.priceMinor / 100).toFixed(2) : "");
    setTitle(l.title ?? "");
    setFilled(true);
  }, [l, filled]);

  const name = l?.channelName ?? "this marketplace";
  return (
    <Sheet scroll title={`Change ${l?.titleFixed ? "price" : "price or title"} on ${name} only`}>
      {screen.status === "loading" ? <Skeleton height={200} /> : null}
      {screen.status === "error" ? <Notice kind="error">{screen.error.message}</Notice> : null}
      {screen.status === "ready" && !l ? <Notice>That listing isn't here any more.</Notice> : null}
      {l && !l.canChangeOwn ? <Notice>That listing is not live yet. Try again once it is.</Notice> : null}
      {l?.canChangeOwn ? (
        <>
          {error ? <Notice kind="error">{error}</Notice> : null}
          <Field
            label="Price, £"
            value={price}
            onChangeText={setPrice}
            keyboardType="decimal-pad"
            inputAccessoryViewID="price-done"
          />
          <KeyboardDone id="price-done" />
          {l.titleFixed ? null : <Field label="Title" value={title} onChangeText={setTitle} maxLength={500} />}
          <Button
            label="Save for this marketplace"
            busy={action.busy}
            onPress={async () => {
              setError(null);
              const priceMinor = price.trim() ? parsePounds(price) : undefined;
              if (priceMinor === null) {
                setError("Enter a price like 45 or 44.99.");
                return;
              }
              const t = title.trim();
              const values = {
                ...(priceMinor !== undefined && priceMinor !== l.priceMinor ? { priceMinor } : {}),
                ...(!l.titleFixed && t && t !== (l.title ?? "").trim() ? { title: t } : {}),
              };
              // Nothing changed: nothing to send, as on the web.
              if (Object.keys(values).length === 0) {
                router.back();
                return;
              }
              const r = await action.run(`products/${id}/listings/${l.id}/own`, values);
              if (!r.ok) {
                setError(r.error);
                return;
              }
              setFlash(`listing:${l.id}`, { kind: "ok", text: r.notice });
              router.back();
            }}
          />
          <Text variant="small" tone="ink3">
            Only this marketplace changes. Your product and other marketplaces stay as they are.
          </Text>
        </>
      ) : null}
    </Sheet>
  );
}
