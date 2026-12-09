import { categories, getCategory, getTool, tools } from "@/lib/registry/tools";
import { OG_CONTENT_TYPE, OG_SIZE, ogImage } from "@/lib/seo/og-card";

export const alt = "frebies tool";
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;
export const dynamic = "force-static";

export function generateStaticParams() {
  return tools.map((tool) => ({ category: tool.category, tool: tool.slug }));
}

export default async function Image({ params }: { params: Promise<{ category: string; tool: string }> }) {
  const { category: categorySlug, tool: slug } = await params;
  const tool = getTool(categorySlug, slug)!;
  const category = getCategory(categorySlug)!;
  const index = String(categories.indexOf(category) + 1).padStart(2, "0");
  const badge =
    tool.tier === "free"
      ? tool.engine === "browser"
        ? "Free · runs in your browser"
        : "Free"
      : "AI tool · clear credit pricing";
  return ogImage({
    eyebrow: `${index} // ${category.name}`,
    title: tool.name,
    subtitle: tool.tagline,
    badge,
  });
}
