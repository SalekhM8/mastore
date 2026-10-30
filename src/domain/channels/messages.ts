/**
 * Marketplace refusals worded for a seller. TikTok's are written for developers ("Invalid Parameter. Parameter `Neckline` is invalid
 * because the request is missing product attribute ID `100393`."). The ones a seller can act on are
 * said plainly; anything else is passed on as TikTok wrote it.
 */
export function plainMarketplaceMessage(message: string): string {
  const attr = message.match(/Parameter `([^`]+)` is invalid because the request is missing product attribute/i);
  if (attr?.[1])
    return `TikTok Shop needs "${attr[1]}" filled in for this category. Add it for TikTok Shop on the product, then publish again.`;
  return message;
}
