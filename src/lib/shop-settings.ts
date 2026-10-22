import type { Channel } from "@/domain/channels/types";
import { bufferFor } from "@/domain/ledger/buffer";

/**
 * The shop settings form, described once: what it asks for each marketplace, the options, the hints
 * and the current answers. The web's settings page and the phone app both render this, and both save
 * through saveShopSettings (src/lib/operations/channels.ts), which checks the same fields.
 */

export interface ShopField {
  name: string;
  label: string;
  kind: "select" | "text" | "decimal" | "number";
  options?: readonly (readonly [string, string])[];
  value: string;
  hint?: string;
  placeholder?: string;
  required?: boolean;
}

export interface ShopSection {
  intro?: string;
  fields: ShopField[];
  outro?: string;
}

/** eBay UK domestic services, codes as returned by GeteBayDetails (checked 8 Oct 2026). */
export const EBAY_SERVICES: readonly (readonly [string, string])[] = [
  ["UK_RoyalMailSecondClassStandard", "Royal Mail 2nd Class"],
  ["UK_RoyalMailFirstClassStandard", "Royal Mail 1st Class"],
  ["UK_RoyalMail48", "Royal Mail 48"],
  ["UK_RoyalMail24", "Royal Mail 24"],
  ["UK_RoyalMailTracked", "Royal Mail Tracked 48"],
  ["UK_RoyalMailNextDay", "Royal Mail Tracked 24"],
  ["UK_RoyalMailSpecialDeliveryNextDay", "Royal Mail Special Delivery 1pm"],
  ["UK_myHermesDoorToDoorService", "Evri Tracked"],
  ["UK_PackLinkPostable", "Evri Postable"],
  ["UK_Yodel48", "InPost 48"],
  ["UK_DPDNextDay", "DPD Next Day"],
  ["UK_Parcelforce48", "Parcelforce 48"],
  ["UK_OtherCourier48", "Other 48 hour courier"],
  ["UK_CollectInPerson", "Collection in person"],
];

export const ETSY_WHEN: readonly (readonly [string, string])[] = [
  ["made_to_order", "Made to order"],
  ["2020_2026", "2020 to 2026"],
  ["2010_2019", "2010 to 2019"],
  ["2007_2009", "2007 to 2009"],
  ["2000_2006", "2000 to 2006 (vintage)"],
  ["1990s", "1990s (vintage)"],
  ["1980s", "1980s (vintage)"],
  ["1970s", "1970s (vintage)"],
  ["1960s", "1960s (vintage)"],
  ["1950s", "1950s (vintage)"],
  ["before_2007", "Varies, before 2007"],
];

const CHOOSE: readonly [string, string] = ["", "Choose"];

export function shopSettingsForm(channel: Channel, label: string, d: Readonly<Record<string, string>>): ShopSection[] {
  const sections: ShopSection[] = [];
  if (channel === "ebay") {
    const returns =
      d.ebay_returnsAccepted === "false"
        ? "none"
        : d.ebay_returnsWithin
          ? `${d.ebay_returnsWithin.replace("Days_", "")}_${d.ebay_returnsPaidBy ?? "Buyer"}`
          : "30_Buyer";
    sections.push({
      fields: [
        {
          name: "ebay_shippingService",
          label: "Postage service",
          kind: "select",
          options: EBAY_SERVICES,
          value: d.ebay_shippingService ?? "UK_RoyalMailSecondClassStandard",
        },
        {
          name: "ebay_shippingCost",
          label: "Postage cost to the buyer (£)",
          kind: "decimal",
          value: d.ebay_shippingCostMinor ? (Number(d.ebay_shippingCostMinor) / 100).toFixed(2) : "0.00",
          hint: "0.00 means free postage.",
        },
        {
          name: "ebay_dispatchDays",
          label: "Dispatch within",
          kind: "select",
          options: ["0", "1", "2", "3", "4", "5", "10"].map(
            (n) => [n, n === "0" ? "Same day" : `${n} working day${n === "1" ? "" : "s"}`] as const,
          ),
          value: d.ebay_dispatchDays ?? "2",
        },
        {
          name: "ebay_returns",
          label: "Returns",
          kind: "select",
          options: [
            ["30_Buyer", "30 days, buyer pays return postage"],
            ["30_Seller", "30 days, free returns"],
            ["60_Seller", "60 days, free returns"],
            ["14_Buyer", "14 days, buyer pays return postage"],
            ["none", "No returns"],
          ],
          value: returns,
          hint: "Business sellers on eBay UK must accept returns for most items under consumer law.",
        },
        {
          name: "ebay_postalCode",
          label: "Item location postcode",
          kind: "text",
          value: d.ebay_postalCode ?? "",
          placeholder: "B11 1LW",
        },
      ],
    });
  } else if (channel === "etsy") {
    sections.push({
      intro:
        "Etsy asks these on every listing. Answer for most of what you sell; you can change them on a single product.",
      fields: [
        {
          name: "etsy_who_made",
          label: "Who makes your items?",
          kind: "select",
          options: [
            CHOOSE,
            ["i_did", "I make them"],
            ["collective", "A member of my shop"],
            ["someone_else", "Another company or person"],
          ],
          value: d.etsy_who_made ?? "",
          required: true,
        },
        {
          name: "etsy_is_supply",
          label: "What do you sell?",
          kind: "select",
          options: [CHOOSE, ["false", "Finished products"], ["true", "Craft supplies and tools"]],
          value: d.etsy_is_supply ?? "",
          required: true,
        },
        {
          name: "etsy_when_made",
          label: "When are they usually made?",
          kind: "select",
          options: [CHOOSE, ...ETSY_WHEN],
          value: d.etsy_when_made ?? "",
          required: true,
        },
      ],
      outro: "Postage and returns come from your Etsy shop's own delivery profile and return policy.",
    });
  } else if (channel === "tiktok") {
    sections.push({
      fields: [
        {
          name: "tiktok_weight_kg",
          label: "Usual parcel weight (kg)",
          kind: "decimal",
          value: d.tiktok_weight_kg ?? "0.5",
          hint: "TikTok needs a weight on every product. You can change it on a single product.",
          required: true,
        },
        {
          name: "tiktok_size_cm",
          label: "Usual parcel size (cm, length x width x height)",
          kind: "text",
          value: d.tiktok_size_cm ?? "30 x 20 x 5",
          hint: "TikTok needs a parcel size on every product too. You can change it on a single product.",
          required: true,
        },
      ],
      outro: `Postage and returns come from your ${label} account settings.`,
    });
  } else {
    sections.push({ fields: [], intro: `Postage and returns come from your ${label} account settings.` });
  }
  sections.push({
    intro: `Price on ${label}. Your product keeps one price; this shop shows it adjusted by this rule.`,
    fields: [
      {
        name: "price_adjust_type",
        label: "Price rule",
        kind: "select",
        options: [
          ["none", "Same as my product price"],
          ["percent", "Add or take off a percentage"],
          ["fixed", "Add or take off a fixed amount (£)"],
        ],
        value: d.price_adjust_type ?? "none",
      },
      {
        name: "price_adjust_value",
        label: "Amount",
        kind: "decimal",
        value:
          d.price_adjust_type === "fixed"
            ? (Number(d.price_adjust_value ?? 0) / 100).toFixed(2)
            : (d.price_adjust_value ?? "0"),
        hint: 'For example 10 for +10%, or 1.50 for +£1.50. A minus number takes off. Ignored when the rule is "Same as my product price".',
      },
      {
        name: "price_round",
        label: "Ending",
        kind: "select",
        options: [
          ["none", "Keep the price as it is"],
          ["99", "Round up to end in .99"],
        ],
        value: d.price_round ?? "none",
      },
    ],
  });
  sections.push({
    intro: `Stock on ${label}. Hold some back so your last items sell on shops that update straight away, and the same item is never sold twice.`,
    fields: [
      {
        name: "stock_buffer",
        label: "Hold back",
        kind: "number",
        value: String(bufferFor(channel, d)),
        hint:
          channel === "amazon"
            ? "Amazon takes 5 to 15 minutes to show a new number, so it holds back 1 by default: with 3 in stock, Amazon shows 2. One-off items are never held back."
            : "With 3 in stock and 1 held back, this shop shows 2. One-off items are never held back. 0 shows everything.",
      },
    ],
  });
  return sections;
}

/** eBay's instant updates, in words, or null for other marketplaces. */
export function instantUpdatesText(channel: Channel, settings: Readonly<Record<string, unknown>>): string | null {
  if (channel !== "ebay") return null;
  const until =
    settings.instant_updates === true && typeof settings.instant_updates_expire_at === "string"
      ? new Date(settings.instant_updates_expire_at).toLocaleDateString("en-GB", {
          day: "numeric",
          month: "long",
          year: "numeric",
          timeZone: "Europe/London",
        })
      : null;
  return until
    ? `On until ${until}. eBay tells Mastore about a sale the moment it happens, so stock moves on your other marketplaces within seconds.`
    : "Off. Mastore still checks eBay for sales every few minutes. With instant updates on, eBay tells Mastore about a sale the moment it happens.";
}
