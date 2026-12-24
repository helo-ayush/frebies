import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ToolCards } from "@/components/dashboard/ToolCards";
import { JsonLd } from "@/components/seo/JsonLd";
import { categories, getCategory, toolsForCategory } from "@/lib/registry/tools";
import { categoryMetadata } from "@/lib/seo/metadata";
import { categoryJsonLd } from "@/lib/seo/schema";

export const dynamicParams = false;

type CategoryParams = { params: Promise<{ category: string }> };

export function generateStaticParams() {
  return categories.map((category) => ({ category: category.slug }));
}

export async function generateMetadata({ params }: CategoryParams): Promise<Metadata> {
  const { category } = await params;
  const match = getCategory(category);
  return match ? categoryMetadata(match) : {};
}

export default async function CategoryPage({ params }: CategoryParams) {
  const { category: slug } = await params;
  const category = getCategory(slug);
  if (!category) notFound();

  return (
    <div className="mx-auto max-w-[1180px] px-[var(--fb-pad)] pb-16 pt-[clamp(24px,5vh,56px)]">
      <JsonLd data={categoryJsonLd(category)} />
      <h1 className="text-[clamp(25px,2.7vw,32px)] font-semibold !tracking-[-0.03em]">{category.title}</h1>
      <p className="mb-8 mt-1.5 max-w-[640px] text-[15px] leading-[1.5] text-muted">{category.description}</p>
      <ToolCards tools={toolsForCategory(category.slug)} />
    </div>
  );
}
