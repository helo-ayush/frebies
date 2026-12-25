import type { Metadata } from "next";
import { Home } from "@/components/home/Home";
import { JsonLd } from "@/components/seo/JsonLd";
import { HOME_FAQ } from "@/lib/seo/home-faq";
import { homeMetadata } from "@/lib/seo/metadata";
import { homeJsonLd } from "@/lib/seo/schema";

export const metadata: Metadata = homeMetadata();

export default function Page() {
  return (
    <>
      <JsonLd data={homeJsonLd(HOME_FAQ)} />
      <Home />
    </>
  );
}
