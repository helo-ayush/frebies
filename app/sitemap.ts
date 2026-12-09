import type { MetadataRoute } from "next";
import { categories, liveTools } from "@/lib/registry/tools";
import { absoluteUrl } from "@/lib/site";

export const dynamic = "force-static";

/** Only pages Google may index: tools still marked "soon" carry noindex, so they stay out. */
export default function sitemap(): MetadataRoute.Sitemap {
  const lastModified = new Date();

  return [
    {
      url: absoluteUrl("/"),
      lastModified,
      changeFrequency: "weekly",
      priority: 1,
    },
    ...categories.map((category) => ({
      url: absoluteUrl(`/${category.slug}`),
      lastModified,
      changeFrequency: "weekly" as const,
      priority: 0.8,
    })),
    ...liveTools.map((tool) => ({
      url: absoluteUrl(tool.path),
      lastModified,
      changeFrequency: "weekly" as const,
      priority: 0.9,
    })),
  ];
}
