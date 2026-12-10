import type { Metadata } from "next";
import type { Category, Tool } from "@/lib/registry/tools";
import { absoluteUrl } from "@/lib/site";

export const SITE_NAME = "frebies";

export const HOME_TITLE = "Free Online PDF, Image, Audio & Video Tools | frebies";
export const HOME_DESCRIPTION =
  "Free online tools to edit, merge and split PDFs, convert and compress images, and trim audio. No sign-up, no watermark. AI upscaling and dubbing too.";

const HOME_IMAGE = {
  url: "/opengraph-image",
  width: 1200,
  height: 630,
  alt: "frebies: free online PDF, image, audio and video tools",
};

/** Shared Open Graph fields. A page's openGraph replaces its parent's, so every page spreads this in. */
const ogBase = { type: "website", siteName: SITE_NAME, locale: "en_US" } as const;

export function homeMetadata(): Metadata {
  return {
    title: { absolute: HOME_TITLE },
    description: HOME_DESCRIPTION,
    alternates: { canonical: "/" },
    // The home page sets its own openGraph, which hides the inherited app/opengraph-image, so name it here.
    openGraph: { ...ogBase, title: HOME_TITLE, description: HOME_DESCRIPTION, url: absoluteUrl("/"), images: [HOME_IMAGE] },
    twitter: { card: "summary_large_image", title: HOME_TITLE, description: HOME_DESCRIPTION, images: [HOME_IMAGE] },
    robots: { index: true, follow: true },
  };
}

/**
 * A plain site page (about, contact, the policies). It has no share image of its own, and its openGraph
 * replaces the inherited one, so it names the site's image like the home page does.
 */
export function pageMetadata(page: { path: string; title: string; description: string }): Metadata {
  const title = `${page.title} | ${SITE_NAME}`;

  return {
    title: { absolute: title },
    description: page.description,
    alternates: { canonical: page.path },
    openGraph: { ...ogBase, title, description: page.description, url: absoluteUrl(page.path), images: [HOME_IMAGE] },
    twitter: { card: "summary_large_image", title, description: page.description, images: [HOME_IMAGE] },
    robots: { index: true, follow: true },
  };
}

export function toolMetadata(tool: Tool): Metadata {
  const title = `${tool.seo.title} | ${SITE_NAME}`;
  const description = tool.seo.metaDescription;

  return {
    title: { absolute: title },
    description,
    keywords: tool.keywords,
    alternates: { canonical: tool.path },
    openGraph: { ...ogBase, title, description, url: absoluteUrl(tool.path) },
    twitter: { card: "summary_large_image", title, description },
    robots: { index: tool.status === "live", follow: true },
  };
}

export function categoryMetadata(category: Category): Metadata {
  const title = `${category.metaTitle} | ${SITE_NAME}`;

  return {
    title: { absolute: title },
    description: category.metaDescription,
    alternates: { canonical: `/${category.slug}` },
    openGraph: { ...ogBase, title, description: category.metaDescription, url: absoluteUrl(`/${category.slug}`) },
    twitter: { card: "summary_large_image", title, description: category.metaDescription },
    robots: { index: true, follow: true },
  };
}
