import { describe, expect, it } from "vitest";
import { shareableUrl, sourceOfVisit } from "@/domain/attribution";

const at = (url: string, referrer = "") => sourceOfVisit({ url, referrer });

describe("sourceOfVisit", () => {
  it("prefers our own tag over everything else", () => {
    expect(at("https://mastorehq.com/?src=meta-oversell&fbclid=abc", "https://l.instagram.com/")).toBe("meta-oversell");
  });

  it("reads utm_source, as ChatGPT and newsletters send it", () => {
    expect(at("https://mastorehq.com/?utm_source=chatgpt.com")).toBe("utm-chatgpt-com");
  });

  it("names an untagged ad click by its click id", () => {
    expect(at("https://mastorehq.com/?fbclid=abc")).toBe("meta-click");
    expect(at("https://mastorehq.com/pricing?ttclid=abc")).toBe("tiktok-click");
  });

  it("names the site that linked here", () => {
    expect(at("https://mastorehq.com/", "https://l.instagram.com/")).toBe("ref-instagram");
    expect(at("https://mastorehq.com/", "https://www.google.co.uk/")).toBe("ref-google");
    expect(at("https://mastorehq.com/", "https://www.bing.com/search?q=x")).toBe("ref-bing");
    expect(at("https://mastorehq.com/", "https://claude.ai/chat/1")).toBe("ref-claude");
    expect(at("https://mastorehq.com/", "https://t.co/abc")).toBe("ref-x");
    expect(at("https://mastorehq.com/", "https://some-blog.example.co.uk/post")).toBe("ref-some-blog-example-co-uk");
  });

  it("says nothing for a typed address or our own pages", () => {
    expect(at("https://mastorehq.com/")).toBeNull();
    expect(at("https://mastorehq.com/pricing", "https://mastorehq.com/")).toBeNull();
    expect(at("https://www.mastorehq.com/pricing", "https://mastorehq.com/")).toBeNull();
  });

  it("never returns a tag the database would reject", () => {
    const tag = at("https://mastorehq.com/", `https://${"a".repeat(60)}.example.com/`);
    expect(tag).toMatch(/^[a-z0-9][a-z0-9-]{0,31}$/);
  });
});

describe("shareableUrl", () => {
  it("keeps campaign tags and drops everything else", () => {
    expect(
      shareableUrl("https://mastorehq.com/signup?src=meta-time&utm_campaign=launch&sent=a%40b.co&error=x#top"),
    ).toBe("https://mastorehq.com/signup?src=meta-time&utm_campaign=launch");
  });

  it("leaves a plain address alone and survives a broken one", () => {
    expect(shareableUrl("https://mastorehq.com/pricing")).toBe("https://mastorehq.com/pricing");
    expect(shareableUrl("/app/sales?notice=Sold+to+Jane")).toBe("/app/sales");
  });
});
