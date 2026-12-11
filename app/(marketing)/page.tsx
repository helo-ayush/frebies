import type { Metadata } from "next";
import { Motion } from "@/components/ui";
import { JsonLd } from "@/components/seo/JsonLd";
import { HOME_FAQ } from "@/lib/seo/home-faq";
import { homeMetadata } from "@/lib/seo/metadata";
import { homeJsonLd } from "@/lib/seo/schema";
import { About, Closing, Footer, Questions } from "@/components/landing/site/Closing";
import { Hero } from "@/components/landing/site/Hero";
import { Journey } from "@/components/landing/site/Journey";
import { Nav } from "@/components/landing/site/Nav";
import { Pricing } from "@/components/landing/site/Pricing";
import { Toolbox } from "@/components/landing/site/Toolbox";

export const metadata: Metadata = homeMetadata();

export default function Page() {
  return (
    <Motion>
      <JsonLd data={homeJsonLd(HOME_FAQ)} />
      <Nav />
      <main>
        <Hero />
        <About />
        <Toolbox />
        <Journey />
        <Pricing />
        <Questions />
        <Closing />
      </main>
      <Footer />
    </Motion>
  );
}
