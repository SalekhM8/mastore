import type { MetadataRoute } from "next";

export default function sitemap(): MetadataRoute.Sitemap {
  const base = "https://mastorehq.com";
  return ["", "/pricing", "/ai", "/contact", "/privacy", "/terms", "/signup"].map((p) => ({
    url: `${base}${p}`,
    changeFrequency: p === "" || p === "/pricing" ? "weekly" : "monthly",
    priority: p === "" ? 1 : 0.6,
  }));
}
