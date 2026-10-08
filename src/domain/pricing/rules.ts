/**
 * Per-shop price rules, set once per connected shop: "Amazon +15%", "Etsy +£1.50, end in .99".
 * The product keeps one base price; each shop gets base price adjusted by its rule. Pure.
 */

export interface PriceRule {
  readonly type: "none" | "percent" | "fixed";
  /** Percent (15 = +15%) or pence (150 = +£1.50). Negative values discount. */
  readonly value: number;
  /** "99": round up to the next .99 (12.31 -> 12.99). */
  readonly round: "none" | "99";
}

export const NO_RULE: PriceRule = { type: "none", value: 0, round: "none" };

export function ruleFrom(defaults: Readonly<Record<string, unknown>> | undefined): PriceRule {
  const d = defaults ?? {};
  const type = d.price_adjust_type === "percent" || d.price_adjust_type === "fixed" ? d.price_adjust_type : "none";
  const value = Number(d.price_adjust_value ?? 0);
  return {
    type,
    value: Number.isFinite(value) ? value : 0,
    round: d.price_round === "99" ? "99" : "none",
  };
}

/** The price one shop shows for a product, in pence. Never below 1p. */
export function priceFor(baseMinor: number, rule: PriceRule): number {
  let p = baseMinor;
  if (rule.type === "percent") p = Math.round(baseMinor * (1 + rule.value / 100));
  else if (rule.type === "fixed") p = baseMinor + Math.round(rule.value);
  if (rule.round === "99" && p > 0) p = Math.floor(p / 100) * 100 + 99;
  return Math.max(1, p);
}

export function describeRule(rule: PriceRule): string {
  if (rule.type === "none" && rule.round === "none") return "Same as your product price";
  const adj =
    rule.type === "percent"
      ? `${rule.value >= 0 ? "+" : ""}${rule.value}%`
      : rule.type === "fixed"
        ? `${rule.value >= 0 ? "+" : "−"}£${(Math.abs(rule.value) / 100).toFixed(2)}`
        : "";
  return [adj, rule.round === "99" ? "ending in .99" : ""].filter(Boolean).join(", ");
}
