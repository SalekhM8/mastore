import { PLANS, type PlanId, planForOrders } from "./plans";

/**
 * The new-seller welcome's facts and savings, worked out from the seller's own answers. Pure.
 * Every assumption here is printed on the welcome next to the number it makes, so change both together.
 */

/** "What do you sell? Mostly…". `oneOff`: most stock is one of a kind, so a second sale is likelier. */
export const WELCOME_CATEGORIES = [
  { id: "preloved", label: "Vintage & preloved clothing", noun: "vintage and preloved", oneOff: true },
  { id: "collect", label: "Collectables & antiques", noun: "collectables", oneOff: true },
  { id: "books", label: "Books & media", noun: "books", oneOff: true },
  { id: "handmade", label: "Handmade & crafts", noun: "handmade", oneOff: false },
  { id: "candles", label: "Candles & home fragrance", noun: "candle", oneOff: false },
  { id: "jewellery", label: "Jewellery & accessories", noun: "jewellery", oneOff: false },
  { id: "home", label: "Homeware & gifts", noun: "homeware", oneOff: false },
  { id: "new", label: "New branded stock", noun: "new-stock", oneOff: false },
] as const;

export type WelcomeCategoryId = (typeof WELCOME_CATEGORIES)[number]["id"];
export type WelcomeCategory = (typeof WELCOME_CATEGORIES)[number];

export function welcomeCategory(input: unknown): WelcomeCategory | null {
  return WELCOME_CATEGORIES.find((c) => c.id === input) ?? null;
}

export interface VolumeRange {
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly start: number;
}

export const ORDERS_PER_MONTH: VolumeRange = { min: 5, max: 1000, step: 5, start: 100 };
export const NEW_ITEMS_PER_MONTH: VolumeRange = { min: 5, max: 500, step: 5, start: 60 };

/** A slider's value as sent, or null when it is not a whole number inside the slider's range. */
export function volume(input: unknown, range: VolumeRange): number | null {
  const n = typeof input === "number" ? input : typeof input === "string" && input.trim() ? Number(input) : Number.NaN;
  return Number.isInteger(n) && n >= range.min && n <= range.max ? n : null;
}

/** Minutes to copy one listing to one more site, and to fix stock on one site after one order. */
export const MINUTES_TO_COPY_A_LISTING = 6;
export const MINUTES_TO_FIX_STOCK = 2;
/** Share of the by-hand time counted as saved, leaving room for checks. */
export const SHARE_OF_TIME_SAVED = 0.8;
/** What an hour of the seller's time is counted at, in pence. */
export const HOUR_VALUE_MINOR = 1500;
/** What one item sold twice costs: the sale, the fees the marketplace keeps, the refund. Pence. */
export const DOUBLE_SALE_COST_MINOR = 2500;
/** Orders that land on something already sold elsewhere, for each extra site. */
export const DOUBLE_SALE_RATE = 0.01;
export const DOUBLE_SALE_RATE_ONE_OFF = 0.015;
/** What Mastore costs a year on the plan the trial gives: Growth, monthly. Pence. */
export const MASTORE_YEAR_MINOR = PLANS.growth.monthly * 12;

/** A year of the smallest plan that covers this many orders a month, paid monthly. */
export function planYearMinor(ordersPerMonth: number): number {
  return PLANS[planForOrders(ordersPerMonth)].monthly * 12;
}

export interface WelcomeAnswers {
  /** How many places the seller ticked (not counting "Not selling yet"). */
  readonly places: number;
  readonly oneOff: boolean;
  readonly ordersPerMonth: number;
  readonly newItemsPerMonth: number;
}

export interface WelcomeSavings {
  /** Places sold in, at least 1. */
  readonly places: number;
  /** Other sites a listing is copied to and stock fixed on, at least 1. */
  readonly extra: number;
  readonly copyHoursMonth: number;
  readonly stockHoursMonth: number;
  readonly hoursMonth: number;
  readonly doubleSaleRate: number;
  readonly doubleSalesMonth: number;
  readonly hoursSavedYear: number;
  readonly timeValueMinor: number;
  readonly doubleSalesYear: number;
  readonly doubleSalesValueMinor: number;
  /** The plan that covers the seller's orders, and a year of it. */
  readonly planId: PlanId;
  readonly planYearMinor: number;
  /** Back in the seller's pocket a year, after paying for that plan. Can be zero or less for a tiny shop. */
  readonly netMinor: number;
  /** How many times over Mastore pays for itself, rounded down to one decimal place. */
  readonly timesOver: number;
  /** Stock changes a month typed in by hand: every sale, on each other site. */
  readonly stockChangesMonth: number;
}

export function welcomeSavings(a: WelcomeAnswers): WelcomeSavings {
  const places = Math.max(a.places, 1);
  const extra = Math.max(places - 1, 1);
  const copyHoursMonth = (a.newItemsPerMonth * extra * MINUTES_TO_COPY_A_LISTING) / 60;
  const stockHoursMonth = (a.ordersPerMonth * extra * MINUTES_TO_FIX_STOCK) / 60;
  const hoursMonth = copyHoursMonth + stockHoursMonth;
  const doubleSaleRate = a.oneOff ? DOUBLE_SALE_RATE_ONE_OFF : DOUBLE_SALE_RATE;
  const doubleSalesMonth = a.ordersPerMonth * doubleSaleRate * extra;
  const hoursSavedYear = Math.round(hoursMonth * SHARE_OF_TIME_SAVED * 12);
  const timeValueMinor = hoursSavedYear * HOUR_VALUE_MINOR;
  const doubleSalesYear = Math.round(doubleSalesMonth * 12);
  const doubleSalesValueMinor = doubleSalesYear * DOUBLE_SALE_COST_MINOR;
  const back = timeValueMinor + doubleSalesValueMinor;
  const planId = planForOrders(a.ordersPerMonth);
  const yearMinor = planYearMinor(a.ordersPerMonth);
  return {
    places,
    extra,
    copyHoursMonth,
    stockHoursMonth,
    hoursMonth,
    doubleSaleRate,
    doubleSalesMonth,
    hoursSavedYear,
    timeValueMinor,
    doubleSalesYear,
    doubleSalesValueMinor,
    planId,
    planYearMinor: yearMinor,
    netMinor: back - yearMinor,
    timesOver: Math.floor((back / yearMinor) * 10) / 10,
    stockChangesMonth: a.ordersPerMonth * extra,
  };
}

/** "£1,234" from pence, rounded to the pound; "-£473" below zero. */
export function wholePounds(minor: number): string {
  const pounds = Math.round(minor / 100);
  return `${pounds < 0 ? "-" : ""}£${Math.abs(pounds).toLocaleString("en-GB")}`;
}

/** "eBay", "eBay and Etsy", "eBay, Etsy and Amazon". */
export function listWords(words: readonly string[]): string {
  if (words.length < 2) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

export function article(word: string): "a" | "an" {
  return /^[aeiou]/i.test(word) ? "an" : "a";
}

export type FactIcon = "clock" | "sync" | "box" | "tag" | "ebay" | "amazon";

export interface WelcomeFact {
  /** Worked out from the seller's answers, shown with the "From your answers" tag. */
  readonly yours: boolean;
  readonly icon: FactIcon;
  readonly num: string;
  readonly text: string;
  readonly source: string;
}

/**
 * The four fact cards for step 3. `sellsOn` holds the sign-up "Where do you sell?" ids, which decide
 * the marketplace rule card: eBay's defect rate first, else Amazon's cancellation rate, else our own
 * estimate of items sold twice.
 */
export function welcomeFacts(
  a: WelcomeAnswers & { readonly category: WelcomeCategory; readonly sellsOn: readonly string[] },
): WelcomeFact[] {
  const c = welcomeSavings(a);
  const others = c.places > 1 ? `your other ${c.extra}${c.extra === 1 ? " site" : " sites"}` : "a second site";
  const cards: WelcomeFact[] = [
    {
      yours: false,
      icon: "clock",
      num: "36%",
      text: "of a marketplace seller's week goes on manual updates: fixing listings, updating stock and handling returns.",
      source: "ChannelEngine, Marketplace Seller Trends Report 2025. 470 sellers surveyed.",
    },
    {
      yours: true,
      icon: "clock",
      num: `${Math.round(c.hoursMonth)} hours`,
      text: `a month you spend copying ${a.newItemsPerMonth} new listings to ${others} and fixing stock after ${a.ordersPerMonth} orders.`,
      source: "Worked out from your answers: about 6 minutes to copy a listing, 2 minutes to fix stock.",
    },
  ];
  if (a.oneOff)
    cards.push({
      yours: false,
      icon: "box",
      num: "1 of 1",
      text: `Most ${a.category.noun} stock is one of a kind. When it sells on one site it must come off every other site straight away, or someone else buys it.`,
      source: "Why one-off stock is the riskiest to sell in several places.",
    });
  else
    cards.push({
      yours: true,
      icon: "sync",
      num: c.stockChangesMonth.toLocaleString("en-GB"),
      text: "stock changes a month to type in by hand: every sale, on each of your other sites.",
      source: "Worked out from your answers.",
    });
  if (a.sellsOn.includes("ebay"))
    cards.push({
      yours: false,
      icon: "ebay",
      num: "0.5%",
      text: "Cancel an order because it sold elsewhere and eBay counts a defect. Top Rated Sellers must stay at or under 0.5%, from no more than 3 buyers.",
      source: "eBay UK seller performance standards.",
    });
  else if (a.sellsOn.includes("amazon"))
    cards.push({
      yours: false,
      icon: "amazon",
      num: "2.5%",
      text: "Amazon can switch off your listings if more than 2.5% of your orders are cancelled in any 7 days.",
      source: "Amazon Seller Central, cancellation rate policy.",
    });
  else
    cards.push({
      yours: true,
      icon: "tag",
      num: String(Math.max(1, Math.round(c.doubleSalesMonth * 12))),
      text: "items a year likely to sell twice, each one a cancel, a refund and an apology.",
      source: "Our estimate: about 1 in 100 orders, for each extra site.",
    });
  return cards;
}
