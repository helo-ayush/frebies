import { creditLabel, liveTools, type Category, type Faq, type Tool } from "@/lib/registry/tools";
import { HOME_DESCRIPTION, SITE_NAME } from "@/lib/seo/metadata";
import { absoluteUrl } from "@/lib/site";

type Json = Record<string, unknown>;

const ORG_ID = absoluteUrl("/#organization");
const SITE_ID = absoluteUrl("/#website");

/** FAQPage structured data for a list of questions shown on the page. */
export function faqJsonLd(items: Faq[]): Json {
  return {
    "@type": "FAQPage",
    mainEntity: items.map((item) => ({
      "@type": "Question",
      name: item.q,
      acceptedAnswer: { "@type": "Answer", text: item.a },
    })),
  };
}

/**
 * Home page: the site and its publisher (WebSite.name is what Google shows as the site name in
 * results), the list of tools, and the home FAQ.
 */
export function homeJsonLd(faq: Faq[]): Json {
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": ORG_ID,
        name: SITE_NAME,
        url: absoluteUrl("/"),
        logo: { "@type": "ImageObject", url: absoluteUrl("/icon-512.png"), width: 512, height: 512 },
      },
      {
        "@type": "WebSite",
        "@id": SITE_ID,
        name: SITE_NAME,
        alternateName: ["Frebies", "frebies.in"],
        url: absoluteUrl("/"),
        description: HOME_DESCRIPTION,
        inLanguage: "en",
        publisher: { "@id": ORG_ID },
      },
      {
        "@type": "ItemList",
        name: "frebies tools",
        itemListElement: liveTools.map((tool, index) => ({
          "@type": "ListItem",
          position: index + 1,
          name: tool.name,
          url: absoluteUrl(tool.path),
        })),
      },
      faqJsonLd(faq),
    ],
  };
}

export function breadcrumbJsonLd(items: { name: string; path: string }[]): Json {
  return {
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      item: absoluteUrl(item.path),
    })),
  };
}

export function toolJsonLd(tool: Tool, category: Category): Json {
  const graph: Json[] = [
    {
      "@type": "SoftwareApplication",
      name: tool.name,
      description: tool.seo.metaDescription,
      url: absoluteUrl(tool.path),
      applicationCategory:
        tool.category === "document" ? "BusinessApplication" : "MultimediaApplication",
      operatingSystem: "Web",
      browserRequirements: "Requires JavaScript",
      inLanguage: "en",
      isAccessibleForFree: tool.tier === "free",
      publisher: { "@id": ORG_ID },
      featureList: tool.seo.benefits,
      offers:
        tool.tier === "free"
          ? { "@type": "Offer", price: "0", priceCurrency: "INR" }
          : { "@type": "Offer", description: `${creditLabel(tool)}, paid in credits` },
    },
    breadcrumbJsonLd([
      { name: "Home", path: "/" },
      { name: category.title, path: `/${category.slug}` },
      { name: tool.name, path: tool.path },
    ]),
  ];

  if (tool.seo.faq.length > 0) {
    graph.push(faqJsonLd(tool.seo.faq));
  }

  return { "@context": "https://schema.org", "@graph": graph };
}

export function categoryJsonLd(category: Category): Json {
  const graph: Json[] = [
    breadcrumbJsonLd([
      { name: "Home", path: "/" },
      { name: category.title, path: `/${category.slug}` },
    ]),
    {
      "@type": "CollectionPage",
      name: category.title,
      description: category.metaDescription,
      url: absoluteUrl(`/${category.slug}`),
      isPartOf: { "@id": SITE_ID },
    },
  ];

  if (category.faq.length > 0) {
    graph.push(faqJsonLd(category.faq));
  }

  return { "@context": "https://schema.org", "@graph": graph };
}
