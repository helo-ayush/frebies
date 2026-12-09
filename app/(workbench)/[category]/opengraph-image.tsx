import { categories, getCategory } from "@/lib/registry/tools";
import { OG_CONTENT_TYPE, OG_SIZE, ogImage } from "@/lib/seo/og-card";

export const alt = "frebies tool category";
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;
export const dynamic = "force-static";

export function generateStaticParams() {
  return categories.map((category) => ({ category: category.slug }));
}

export default async function Image({ params }: { params: Promise<{ category: string }> }) {
  const { category: slug } = await params;
  const category = getCategory(slug)!;
  const index = String(categories.indexOf(category) + 1).padStart(2, "0");
  return ogImage({
    eyebrow: `${index} // ${category.name}`,
    title: category.title,
    subtitle: category.metaDescription,
    badge: "Free tools, credits only for AI",
  });
}
