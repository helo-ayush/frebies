import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { JsonLd } from "@/components/seo/JsonLd";
import { CreditOffers } from "@/components/billing/CreditOffers";
import { CostCalculator } from "@/components/billing/CostCalculator";
import { Fold } from "@/components/billing/Fold";
import { FreeDay } from "@/components/billing/FreeDay";
import { RESET_CLOCK, creditWord } from "@/components/billing/format";
import { TEXT_LINK } from "@/components/billing/styles";
import { PRICE_NOTES } from "@/components/legal/LegalPage";
import { DAILY_FREE_CREDITS, MONTHLY_PLANS } from "@/lib/billing/catalog";
import { FAIR_USE_LINES, FAIR_USE_RUNS_PER_DAY } from "@/lib/billing/fair-use";
import { PRICE_TABLE, type PricedTool, dubCost, dubScriptCost, sttCost, ttsCost, upscaleCost, vocalCost } from "@/lib/billing/prices";
import type { Faq } from "@/lib/registry/tools";
import { pageMetadata } from "@/lib/seo/metadata";
import { CREDITS_LIVE } from "@/lib/site/business";
import { breadcrumbJsonLd, faqJsonLd } from "@/lib/seo/schema";

export const metadata: Metadata = pageMetadata({
  path: "/pricing",
  title: "Pricing",
  description: CREDITS_LIVE
    ? `${DAILY_FREE_CREDITS} free credits a day for every eligible account. Monthly passes paid once with no autopay, and top-up credits that never expire. The free tools need no credits at all.`
    : `The AI tools are free for signed-in accounts while we set up credits. Then: ${DAILY_FREE_CREDITS} free credits a day for every eligible account, monthly passes paid once with no autopay, and top-ups that never expire.`,
});

const passDays = MONTHLY_PLANS[0]?.days ?? 30;

/** Real runs priced with the same functions the media worker uses (lib/billing/prices.ts). */
const quickUpscale = upscaleCost({ mode: "fast", outWidth: 2000, outHeight: 1500 });
const EXAMPLES: Partial<Record<PricedTool, { what: string; credits: number }[]>> = {
  upscale: [
    { what: "1000 × 750 photo 2× (Fast)", credits: quickUpscale },
    { what: "1920 × 1080 frame to 4K (Best detail)", credits: upscaleCost({ mode: "best", outWidth: 3840, outHeight: 2160 }) },
  ],
  vocal: [{ what: "3½-minute song", credits: vocalCost({ durationSec: 210 }) }],
  tts: [{ what: "1,200-character script", credits: ttsCost({ characters: 1200, customVoice: false }) }],
  stt: [{ what: "10-minute interview", credits: sttCost({ durationSec: 600 }) }],
  "dub-script": [{ what: "1-minute clip", credits: dubScriptCost({ durationSec: 60 }) }],
  dub: [{ what: "1-minute clip, one language", credits: dubCost({ durationSec: 60, languages: 1 }) }],
};
const scriptMinute = dubScriptCost({ durationSec: 60 });
const dubMinute = dubCost({ durationSec: 60, languages: 1 });
/** An answer can end with a link (shown on the page; the structured data keeps the plain answer). */
type PricingFaq = Faq & { more?: { href: string; label: string } };

const FAQ: PricingFaq[] = [
  {
    q: "Who gets the daily credits?",
    a: "Every eligible account: one signed in with a verified, regular email address (not a temporary or forwarding one), one account per email address, with a limited number of new accounts per network and per day. An account without them can still buy credits. The Terms of Service have the details.",
    more: { href: "/terms", label: "Read the Terms of Service" },
  },
  {
    q: "What happens to credits I don't use?",
    a: `Daily credits refill at ${RESET_CLOCK} (midnight India time) and don't carry over to the next day. Pass credits end with the pass. Top-up credits never expire. The ones that run out soonest are used first: daily, then pass, then top-up.`,
  },
  {
    q: "What if a run fails, or I stop it?",
    a: "The credits of a failed run come back to your account by themselves. Daily credits come back on the same India day, and pass credits while the pass lasts. A dub into several languages is settled language by language, so only a language that fails gives its credits back. A run you stop or delete once its work has begun is charged in full, since the servers are already working on it; one you stop before that gives all its credits back. A transcription, script or translation that is cut off (you stop it, close the page or lose the connection) gives its credits back by itself.",
    more: { href: "/refund-policy#failed-runs", label: "Read the refund policy" },
  },
  {
    q: "Is a pass a subscription?",
    a: `No. A pass is paid once and lasts ${passDays} days. There is no autopay and nothing renews by itself; buy another pass only if you want one. Buying one while a pass runs adds its credits and moves the end date.`,
  },
  {
    q: "Can I get my money back?",
    a: "A purchase can be refunded within 7 days if none of its credits have been used. Credits themselves have no cash value and can't be moved to another account. The refund policy has the details.",
    more: { href: "/refund-policy", label: "Read the refund policy" },
  },
  {
    q: "How do I pay?",
    a: "Through Razorpay, in Indian rupees. You pay in Razorpay's own window, so frebies never sees your card or bank details.",
  },
];

/** A price in two weights: what you pay, and its minimum in brackets; one line for each way to run the tool. */
function Price({ text }: { text: string }) {
  return (
    <>
      {text.split(/(?<=\.) (?=[A-Z])/).map((line) => {
        return (
          <span key={line} className="block [&+&]:mt-1">
            {line.split(/(\([^)]*\))/).map((part, index) =>
              part.startsWith("(") ? (
                <span key={index} className="text-faint">
                  {part}
                </span>
              ) : (
                part
              ),
            )}
          </span>
        );
      })}
    </>
  );
}

/** Every AI tool, its price and what a real run comes to: the full list, folded away under the calculator. */
function PriceList() {
  return (
    <ul className="divide-y divide-line border-t border-line">
      {PRICE_TABLE.map((line) => {
        const [name, part] = line.name.split(": ");
        return (
          <li key={line.tool} className="grid gap-x-8 gap-y-1 py-4 leading-[1.5] sm:grid-cols-[210px_minmax(0,1fr)]">
            <p className="font-medium text-ink">
              {name}
              {part ? <span className="block text-[14px] font-normal text-muted first-letter:uppercase">{part}</span> : null}
            </p>
            <div>
              <Price text={line.summary} />
              {EXAMPLES[line.tool]?.map((example) => (
                <p key={example.what} className="mt-1 text-[14px]">
                  {example.what}: <span className="fb-num font-medium text-ink">{creditWord(example.credits)}</span>
                </p>
              ))}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

const LIMITS: { key: string; name: string; text: string }[] = [
  ...FAIR_USE_LINES.map((line) => ({ key: line.kind as string, name: line.name, text: line.limit })),
  { key: "all", name: "Every AI tool", text: `${FAIR_USE_RUNS_PER_DAY} runs a day, retries included` },
];

const SECTION = "mt-[clamp(48px,9vh,84px)] scroll-mt-[calc(var(--fb-bar)+16px)]";

/** A section's name on the left, one line about it on the right. */
function Head({ id, title, children }: { id: string; title: string; children?: ReactNode }) {
  return (
    <div className="bl-head">
      <h2 id={id} className="app-h2">
        {title}
      </h2>
      {children ? <p>{children}</p> : null}
    </div>
  );
}

export default function PricingPage() {
  return (
    <div className="mx-auto max-w-[1500px] px-3 pb-20 max-lg:pt-1">
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@graph": [
            breadcrumbJsonLd([
              { name: "Home", path: "/" },
              { name: "Pricing", path: "/pricing" },
            ]),
            faqJsonLd(FAQ),
          ],
        }}
      />

      <FreeDay />

      <CreditOffers
        returnTo="/pricing"
        sectionClassName="mt-[clamp(32px,5.5vh,52px)]"
        passesHeading={
          <Head id="passes-title" title="More for a month">
            Paid once. Nothing renews by itself.
          </Head>
        }
        topupsHeading={
          <Head id="topups-title" title="Or just a few more">
            Top-up credits never expire.
          </Head>
        }
      />

      <section aria-labelledby="buys-title" className={SECTION}>
        <Head id="buys-title" title="What will it cost?">
          Every AI tool also shows its price before you run it.
        </Head>
        <CostCalculator />
      </section>

      <section id="faq" aria-labelledby="faq-title" className={`${SECTION} bl-print`}>
        <h2 id="faq-title" className="app-h2 lg:pt-4">
          The small print
        </h2>
        <div>
          <Fold id="price-list" title="What does each tool cost, exactly?">
            <PriceList />
            <p className="border-t border-line pt-4 text-[14.5px]">
              {PRICE_NOTES.join(" ")} A dub costs {creditWord(dubMinute)} a minute for each language. Reading and editing a
              dub&apos;s script before it is voiced adds {creditWord(scriptMinute)} a minute.
            </p>
          </Fold>
          <Fold id="daily-limits" title="Are there daily limits?">
            <p>
              Yes, for each AI tool, whatever your credits, so no one account can take the shared servers for itself. A limit
              fills up again bit by bit over 24 hours, and a run it stops is not charged.
            </p>
            <ul className="mt-4 divide-y divide-line border-t border-line">
              {LIMITS.map((limit) => (
                <li key={limit.key} className="flex flex-wrap justify-between gap-x-6 gap-y-0.5 py-3">
                  <span className="font-medium text-ink">{limit.name}</span>
                  <span className="fb-num">{limit.text}</span>
                </li>
              ))}
            </ul>
          </Fold>
          {FAQ.map((item) => (
            <Fold key={item.q} title={item.q}>
              <p>
                {item.a}
                {item.more ? (
                  <>
                    {" "}
                    <Link href={item.more.href} className={TEXT_LINK}>
                      {item.more.label}
                    </Link>
                  </>
                ) : null}
              </p>
            </Fold>
          ))}
          <nav aria-label="Policies" className="mt-6 flex flex-wrap gap-x-6 gap-y-1 text-[14.5px] text-muted">
            {POLICIES.map((link) => (
              <Link key={link.href} href={link.href} className="app-underline py-2 transition-colors hover:text-ink">
                {link.label}
              </Link>
            ))}
          </nav>
        </div>
      </section>
    </div>
  );
}

const POLICIES = [
  { href: "/terms", label: "Terms" },
  { href: "/privacy", label: "Privacy" },
  { href: "/refund-policy", label: "Refunds and cancellations" },
  { href: "/shipping-policy", label: "Delivery" },
  { href: "/contact", label: "Contact" },
];
