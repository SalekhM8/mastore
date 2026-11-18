import { createHmac } from "node:crypto";

/**
 * The token a WooCommerce key pair waits under between the site's POST (server to server, no cookie)
 * and the seller's browser coming back. Derived from the connect state's nonce, which the browser
 * also holds in its cookie, under Mastore's secret: the site, which sees the state, cannot work it
 * out, and only the browser that started the connection can claim the keys.
 */
export function wooKeysToken(secret: string, nonce: string): string {
  return createHmac("sha256", secret).update(`woocommerce-keys:${nonce}`).digest("base64url");
}
