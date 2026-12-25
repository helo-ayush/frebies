import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Clay } from "@/components/clay/Clay";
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
    <div className="mx-auto max-w-[1240px] px-[var(--fb-pad)] pb-20 pt-1 lg:pt-2">
      <JsonLd data={categoryJsonLd(category)} />
      <header data-room={category.slug} data-clay-area data-light className="desk is-short">
        <Clay name={SIGN[category.slug]} eager lively playable className="desk-clay" />
        <div className="desk-words">
          <h1 className="app-h1">{category.title}</h1>
          <p className="mt-4 max-w-[46ch] text-[16px] leading-[1.5] text-[color:var(--on-room-2)] [text-wrap:pretty]">{category.description}</p>
        </div>
      </header>
      <div className="mt-6">
        <ToolCards tools={toolsForCategory(category.slug)} />
      </div>
    </div>
  );
}

/** The object at the top of each kind's page. */
const SIGN = { image: "/image/convert", document: "/document/merge-pdf", audio: "/audio/vocal-remover", video: "/video/dubbing" } as const;
