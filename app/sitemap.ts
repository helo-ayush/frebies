import type { MetadataRoute } from "next";
import { categories, liveTools } from "@/lib/registry/tools";
import { absoluteUrl } from "@/lib/site";
import { POLICY_UPDATED } from "@/lib/site/business";
import { COMPANY_PAGES } from "@/lib/site/pages";

export const dynamic = "force-static";

/** Only pages Google may index: tools still marked "soon" carry noindex, so they stay out. */
export default function sitemap(): MetadataRoute.Sitemap {
  const lastModified = new Date();
  const policiesModified = new Date(`${POLICY_UPDATED}T00:00:00+05:30`);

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
    // About, pricing, contact and the policies. The policies change with the policy date; the prices page with
    // the price table, so it counts as new on every build.
    ...COMPANY_PAGES.map((page) =>
      page.path === "/pricing"
        ? { url: absoluteUrl(page.path), lastModified, changeFrequency: "monthly" as const, priority: 0.7 }
        : { url: absoluteUrl(page.path), lastModified: policiesModified, changeFrequency: "monthly" as const, priority: 0.4 },
    ),
  ];
}
