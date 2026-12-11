import { describe, expect, it } from "vitest";
import { reviewOf } from "@/connectors/tiktok/products";

/** TikTok's real rejection text (24 Nov, review account): HTML, policy links and help-page pointers. */
const REAL = {
  reasons: ["Incomplete Information"],
  suggestions: [
    'Insufficient or Incomplete Product Information<br> <br> The listing needs more product information and/or needs to be completed. For more details on the policy, please review the TikTok Shop Product Listing Guidelines: <a href="https://seller-uk.tiktok.com/university/essay?knowledge_id=6130104607426336&role=1&course_type=1&identity=1">Product Listing</a><br> <br> Sellers must ensure all product titles and descriptions contain complete information accurately describing the product sold. <br> <br> Please ensure that product titles include the product\'s name, brand, and model (if applicable). Additionally, product listings should contain complete details such as material, size, quantity, colour, design, product images, and any other relevant information customers may need to make an informed purchase. <br> <br>To learn about best practices for product listings, click here: <a href="https://seller-uk.tiktok.com/university/essay?identity=1&role=1&knowledge_id=7753820806006530&from=policy">Product Listing Best Practice</a><br> <br>',
  ],
};

describe("TikTok rejection text", () => {
  it("is short plain sentences, without HTML, links or help-page pointers", () => {
    const m = reviewOf({ status: "FAILED", rejection: REAL }).message ?? "";
    expect(m).not.toMatch(/<|>|https?:|click here|For more details|best practices/i);
    expect(m).toBe(
      "TikTok turned this listing down, so buyers cannot see it. Incomplete Information. TikTok suggests: Insufficient or Incomplete Product Information. The listing needs more product information and/or needs to be completed. Change it in Mastore and save: TikTok checks it again, and this page updates by itself.",
    );
  });
});
