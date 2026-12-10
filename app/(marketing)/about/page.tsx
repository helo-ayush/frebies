import type { Metadata } from "next";
import Link from "next/link";
import { Bullets, Detail, LegalPage, andList, creditsNotice, mailto, type LegalSection } from "@/components/legal/LegalPage";
import { DAILY_FREE_CREDITS } from "@/lib/billing/catalog";
import { categories, liveTools } from "@/lib/registry/tools";
import { pageMetadata } from "@/lib/seo/metadata";
import { CREDITS_LIVE, PAYMENTS_LIVE, contact } from "@/lib/site/business";
import { PRICES_HREF } from "@/lib/site/pages";
import { DEFAULT_GENERATION_TTL_HOURS } from "@/lib/storage/retention";

export const metadata: Metadata = pageMetadata({
  path: "/about",
  title: "About",
  description:
    "frebies is a toolbox of free browser tools for images, PDFs and audio, plus AI tools that run on credits. What it is, how it works and who runs it.",
});

const freeTools = liveTools.filter((tool) => tool.tier === "free");
const aiTools = liveTools.filter((tool) => tool.tier === "credits");

const sections: LegalSection[] = [
  {
    id: "what",
    title: "What frebies is",
    content: (
      <>
        <p>
          frebies is a toolbox for the small file jobs: converting, compressing, editing and fixing{" "}
          {andList(categories.map((category) => category.name.toLowerCase()))}. {liveTools.length} tools are ready to use,
          with more on the way.
        </p>
        <p>
          {freeTools.length} of them are free: {andList(freeTools.map((tool) => tool.name))}. The AI tools,{" "}
          {andList(aiTools.map((tool) => tool.name))}, {CREDITS_LIVE ? "use credits" : "will use credits once we switch them on"}.
        </p>
      </>
    ),
  },
  {
    id: "how",
    title: "How it works",
    content: (
      <Bullets
        items={[
          <>The free tools run in your browser. Your files stay on your device, and you don&apos;t need an account.</>,
          <>
            The AI tools run on our server and on the AI providers listed in our <Link href="/privacy">Privacy Policy</Link>.
            They need a free account, show an estimated price before you run them, and give your credits back if a run
            fails.
          </>,
          <>
            Every eligible account gets {DAILY_FREE_CREDITS} free credits a day. More come in top-up packs or 30-day passes,
            paid once, with nothing renewing by itself. See <Link href={PRICES_HREF}>Pricing</Link>.
          </>,
          <>
            AI results are kept for up to {DEFAULT_GENERATION_TTL_HOURS} hours so you can download them, then deleted.
          </>,
        ]}
      />
    ),
  },
  {
    id: "who",
    title: "Who runs it",
    content: (
      <p>
        frebies is built and run
        {contact.legalName ? (
          <>
            {" "}
            by <Detail value={contact.legalName} />
          </>
        ) : (
          " by one person"
        )}
        {contact.place ? (
          <>
            {" "}
            in <Detail value={contact.place} />, India
          </>
        ) : (
          " in India"
        )}
        . {PAYMENTS_LIVE ? "Payments are handled by Razorpay" : "Payments, once they open, are handled by Razorpay"}, and
        the AI tools run on the providers listed in our{" "}
        <Link href="/privacy">Privacy Policy</Link>.
      </p>
    ),
  },
  {
    id: "contact",
    title: "Get in touch",
    content: (
      <p>
        Ideas, problems or questions are welcome
        {contact.email ? (
          <>
            {" "}
            at <Detail value={contact.email} href={mailto} />
          </>
        ) : null}
        . Every way to reach us, including our Grievance Officer, is on the <Link href="/contact">Contact</Link> page.
      </p>
    ),
  },
];

export default function AboutPage() {
  return (
    <LegalPage
      label="Company"
      title="About frebies"
      path="/about"
      intro={<p>Every tool you need for everyday files, mostly free.</p>}
      notice={creditsNotice}
      sections={sections}
    />
  );
}
