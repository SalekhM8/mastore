import type { ShopAddressAsk } from "@contract/app-v1";
import type { ConnectResult } from "./connect";

/**
 * A sheet that hands a choice back to the screen that opened it (a value picker, a category, a
 * scanned code). The opener sets what to ask and what to do with the answer; the sheet reads it once.
 * Held in memory only: nothing about it outlives the app.
 */

export interface Choice {
  value: string;
  label: string;
}

export interface ChooserSpec {
  title: string;
  options: Choice[];
  current?: string | undefined;
  /** Values are suggestions: the seller may type their own. */
  allowCustom: boolean;
  onChoose: (value: string) => void;
}

export interface CategorySpec {
  accountId: string;
  /** "Category" or "Amazon product". */
  label: string;
  suggestions: { id: string; name: string }[];
  onChoose: (c: { id: string; name: string }) => void;
}

/** Shopify and WooCommerce: the store's address, asked before its sign-in (connect or reconnect). */
export interface ShopAddressSpec {
  channel: string;
  channelName: string;
  ask: ShopAddressAsk;
  /** Filled in on reconnect: the address the shop was connected with. */
  value: string;
  /** Connected: the sheet has closed; the opener shows what happened. */
  onConnected: (r: Extract<ConnectResult, { kind: "connected" }>) => void;
}

let chooser: ChooserSpec | null = null;
let category: CategorySpec | null = null;
let shopAddress: ShopAddressSpec | null = null;
let scanTarget: ((code: string) => void) | null = null;

export const handoff = {
  setChooser(s: ChooserSpec) {
    chooser = s;
  },
  chooser: () => chooser,
  setCategory(s: CategorySpec) {
    category = s;
  },
  category: () => category,
  setShopAddress(s: ShopAddressSpec) {
    shopAddress = s;
  },
  shopAddress: () => shopAddress,
  /** The next scan fills a field instead of opening a product. Cleared once used or abandoned. */
  setScanTarget(fn: ((code: string) => void) | null) {
    scanTarget = fn;
  },
  takeScanTarget() {
    const t = scanTarget;
    scanTarget = null;
    return t;
  },
};
