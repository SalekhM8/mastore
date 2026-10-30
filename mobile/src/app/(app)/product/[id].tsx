import type { ProductResponse } from "@contract/app-v1";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { useAction } from "../../../lib/action";
import { useFlash } from "../../../lib/flash";
import { pounds } from "../../../lib/format";
import { useScreen } from "../../../lib/useScreen";
import { colour, radius, space } from "../../../theme/tokens";
import { Back } from "../../../ui/Back";
import { Button } from "../../../ui/Button";
import { ListedOnRow } from "../../../ui/ListedOnRow";
import { PhotoCarousel } from "../../../ui/PhotoCarousel";
import { Card, Notice, Screen, Skeleton } from "../../../ui/primitives";
import { Stat, useStatWidth } from "../../../ui/Stat";
import { StockStepper } from "../../../ui/StockStepper";
import { Text } from "../../../ui/Text";

/** One product: the web's /app/catalogue/[id] for the phone. Sell on opens as its own screen. */
export default function Product() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const screen = useScreen<ProductResponse>(`products/${id}`);
  const [flash, clearFlash] = useFlash(`product:${id}`);
  // Leaving the product leaves its message behind.
  useEffect(() => clearFlash, [clearFlash]);

  // As the web: while a listing is still publishing, check every 3 seconds for up to a minute.
  const publishing = screen.status === "ready" && screen.data.publishing;
  const reload = screen.reload;
  // The latest reload, without restarting the timer on every render.
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  useEffect(() => {
    if (!publishing) return;
    let ticks = 0;
    const t = setInterval(() => {
      ticks += 1;
      void reloadRef.current();
      if (ticks >= 20) clearInterval(t);
    }, 3000);
    return () => clearInterval(t);
  }, [publishing]);

  return (
    <Screen
      refreshing={screen.status === "ready" && screen.refreshing}
      onRefresh={screen.status === "ready" ? screen.refresh : undefined}
    >
      <Back label="Products" fallback="/products" />
      {flash ? <Notice kind={flash.kind}>{flash.text}</Notice> : null}
      {screen.status === "loading" ? <ProductLoading /> : null}
      {screen.status === "error" ? (
        screen.error.code === "not_found" ? (
          <Card>
            <Text variant="bodyStrong">Product not found</Text>
            <Text tone="ink2">
              It may have been removed. Removed products stay under Products › Removed for 30 days.
            </Text>
            <Button tone="secondary" label="Back to products" onPress={() => router.replace("/products")} />
          </Card>
        ) : (
          <>
            <Notice kind="error">{screen.error.message}</Notice>
            <Button label="Try again" onPress={() => void screen.refresh()} />
          </>
        )
      ) : null}
      {screen.status === "ready" ? (
        <>
          {screen.error ? (
            <Notice kind={screen.error.code === "offline" ? "info" : "error"}>{screen.error.message}</Notice>
          ) : null}
          <ProductBody p={screen.data} onChanged={() => void reloadRef.current()} />
        </>
      ) : null}
    </Screen>
  );
}

function ProductBody({ p, onChanged }: { p: ProductResponse; onChanged: () => void }) {
  const stock = useAction();
  // The stock change's result, shown in the stock card where the seller tapped.
  const [stockResult, setStockResult] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  // "Ending on eBay. …", set by the End sheet.
  const [listedFlash, clearListedFlash] = useFlash(`listedOn:${p.id}`);
  useEffect(() => clearListedFlash, [clearListedFlash]);
  const detailWidth = useDetailWidth();
  const margin = p.costMinor === null ? null : p.priceMinor - p.costMinor;
  const details: [string, string][] = [
    ["Type", p.itemTypeLabel],
    ["Condition", p.condition ?? "not set"],
    ["Brand", p.brand ?? "not set"],
    ["Added", p.added],
  ];

  return (
    <>
      <View style={styles.title}>
        {p.sku ? (
          <Text variant="small" tone="ink2">
            {p.sku}
          </Text>
        ) : null}
        <Text variant="largeTitle" accessibilityRole="header">
          {p.title}
        </Text>
      </View>
      <Button tone="tertiary" label="Edit details" onPress={() => router.push(`/edit/${p.id}`)} />

      <PhotoCarousel photos={p.photos} title={p.title} />

      <View style={styles.grid}>
        <Stat label="In stock" value={p.onHand} tone={p.onHand <= 0 ? "bad" : "default"} />
        <Stat label="Price" value={pounds(p.priceMinor)} />
        <Stat label="Cost" value={pounds(p.costMinor)} />
        <Stat label="Margin before fees" value={margin === null ? "unknown" : pounds(margin)} />
      </View>

      <Card>
        {stockResult ? <Notice kind={stockResult.kind}>{stockResult.text}</Notice> : null}
        <StockStepper
          onHand={p.onHand}
          busy={stock.busy}
          onSave={async (quantity) => {
            const r = await stock.run(`products/${p.id}/stock`, { quantity });
            setStockResult(r.ok ? { kind: "ok", text: r.notice } : { kind: "error", text: r.error });
            onChanged();
          }}
        />
      </Card>

      <Card>
        <View style={styles.details}>
          {details.map(([k, v]) => (
            <View key={k} style={[styles.detail, { width: detailWidth }]}>
              <Text variant="small" tone="ink3">
                {k}
              </Text>
              <Text variant="bodyStrong" style={k === "Condition" || k === "Brand" ? styles.capital : undefined}>
                {v}
              </Text>
            </View>
          ))}
          {p.barcode ? (
            <View style={styles.detail}>
              <Text variant="small" tone="ink3">
                Barcode
              </Text>
              <Text variant="bodyStrong">
                {p.barcode}
                {p.barcodeFound ? <Text tone="ink2">{` · Found: ${p.barcodeFound}`}</Text> : null}
              </Text>
            </View>
          ) : null}
        </View>
        <Text variant="small" tone="ink2">
          {p.itemTypeHelp} Change the type under Edit details.
        </Text>
        {p.description ? <Text tone="ink2">{p.description}</Text> : null}
      </Card>

      {listedFlash && !p.listedOn.length ? <Notice kind={listedFlash.kind}>{listedFlash.text}</Notice> : null}
      {p.listedOn.length ? (
        <View style={styles.section}>
          <Text variant="title" accessibilityRole="header">
            Listed on
          </Text>
          <Text tone="ink2">
            Stock is shared everywhere. Title, price and description follow this product, except where a marketplace
            keeps its own.
          </Text>
          {listedFlash ? <Notice kind={listedFlash.kind}>{listedFlash.text}</Notice> : null}
          <Card style={styles.listed}>
            {p.listedOn.map((l, i) => (
              <View key={l.id} style={i > 0 ? styles.divider : undefined}>
                <ListedOnRow productId={p.id} l={l} onChanged={onChanged} />
              </View>
            ))}
          </Card>
        </View>
      ) : null}

      <View style={styles.section}>
        <Text variant="title" accessibilityRole="header">
          Sell on
        </Text>
        <Text tone="ink2">
          Mastore picks each marketplace's category and fills its details from this product. Fix anything flagged and
          publish once.
        </Text>
        <Button tone="secondary" label="Choose where to sell" onPress={() => router.push(`/sell/${p.id}`)} />
      </View>

      <View style={styles.section}>
        <Text variant="title" accessibilityRole="header">
          Remove
        </Text>
        <Card>
          <Text tone="ink2">
            End this item everywhere Mastore keeps it in sync and remove it from your products. A listing Mastore
            doesn't sync (imported but not checked, or on a disconnected marketplace) stays live: end it on that
            marketplace. You can restore the product from Removed for 30 days.
          </Text>
          <Button tone="danger" label="Remove product" onPress={() => router.push(`/remove/${p.id}`)} />
        </Card>
      </View>
    </>
  );
}

/** Details sit two to a row inside the card (screen gutters, card padding, one column gap), as the web's grid on a narrow screen. */
function useDetailWidth(): number {
  const { width } = useWindowDimensions();
  // Less the card's two borders, or two columns are a point too wide and wrap to one.
  const border = StyleSheet.hairlineWidth * 4;
  return Math.floor((width - space.xl * 2 - space.l * 2 - space.l - border) / 2);
}

function ProductLoading() {
  const width = useStatWidth();
  return (
    <>
      <Skeleton width="30%" height={14} />
      <Skeleton width="85%" height={32} />
      <Skeleton height={280} r={radius.card} />
      <View style={styles.grid}>
        {[0, 1, 2, 3].map((i) => (
          <View key={i} style={{ width }}>
            <Skeleton height={96} r={radius.card} />
          </View>
        ))}
      </View>
      <Skeleton height={220} r={radius.card} />
    </>
  );
}

const styles = StyleSheet.create({
  title: { gap: 2 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: space.m },
  details: { flexDirection: "row", flexWrap: "wrap", rowGap: space.l, columnGap: space.l },
  detail: { gap: 2 },
  capital: { textTransform: "capitalize" },
  section: { gap: space.s, marginTop: space.s },
  listed: { paddingVertical: 0, gap: 0 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth * 2, borderTopColor: colour.line },
});
