import { describe, expect, it } from "vitest";
import { htmlToText } from "@/domain/catalogue/text";

describe("htmlToText", () => {
  it("turns TikTok's paragraphs into plain lines", () => {
    expect(htmlToText("<p>A simple ceramic mug.</p><p>Holds 300ml.</p>")).toBe("A simple ceramic mug.\nHolds 300ml.");
  });
  it("keeps list items, line breaks and entities readable", () => {
    expect(
      htmlToText("<p>Fits:<br/>tea &amp; coffee</p><ul><li>Dishwasher safe</li><li>&pound;5&nbsp;only</li></ul>"),
    ).toBe("Fits:\ntea & coffee\n\n• Dishwasher safe\n• £5 only");
  });
  it("drops scripts and styles, and returns empty for markup with no words", () => {
    expect(htmlToText("<style>p{}</style><p></p><script>x()</script>")).toBe("");
  });
});
