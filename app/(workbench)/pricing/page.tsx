import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { JsonLd } from "@/components/seo/JsonLd";
import { CreditOffers } from "@/components/billing/CreditOffers";
import { CostCalculator } from "@/components/billing/CostCalculator";
import { Fold } from "@/components/billing/Fold";
import { RESET_CLOCK, creditWord } from "@/components/billing/format";
import { TEXT_LINK } from "@/components/billing/styles";
import { PRICE_NOTES } from "@/components/legal/LegalPage";
import { DAILY_FREE_CREDITS, MONTHLY_PLANS } from "@/lib/billing/catalog";
import { FAIR_USE_LINES, FAIR_USE_RUNS_PER_DAY } from "@/lib/billing/fair-use";
import { PRICE_TABLE, type PricedTool, dubCost, dubScriptCost, sttCost, ttsCost, upscaleCost, vocalCost } from "@/lib/billing/prices";
import { tools, type Faq } from "@/lib/registry/tools";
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

const freeCount = tools.filter((tool) => tool.tier === "free" && tool.status === "live").length;
const passDays = MONTHLY_PLANS[0]?.days ?? 30;

/** Real runs priced with the same functions the media worker uses (lib/billing/prices.ts). */
const quickUpscale = upscaleCost({ mode: "fast", outWidth: 2000, outHeight: 1500 });
const sttMinute = sttCost({ durationSec: 60 });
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
const dailyUpscales = Math.floor(DAILY_FREE_CREDITS / quickUpscale);
const dailyMinutes = Math.floor(DAILY_FREE_CREDITS / sttMinute);
const scriptMinute = dubScriptCost({ durationSec: 60 });
const dubMinute = dubCost({ durationSec: 60, languages: 1 });
/** An answer can end with a link (shown on the page; the structured data keeps the plain answer). */
type PricingFaq = Faq & { more?: { href: string; label: string } };

const FAQ: PricingFaq[] = [
  {
    q: `What can I do with ${DAILY_FREE_CREDITS} free credits a day?`,
    a: `For example ${dailyUpscales} quick upscales (Fast, up to 4.2 MP each) or ${dailyMinutes} minutes of transcription, every day. The daily credits refill at ${RESET_CLOCK} (midnight India time) and don't carry over to the next day.`,
  },
  {
    q: "Do I have to pay to use frebies?",
    a: `No. The ${freeCount} free tools need no account and no credits. Credits are only for the AI tools, and every eligible account gets ${DAILY_FREE_CREDITS} free credits a day.`,
  },
  {
    q: "Who gets the daily credits?",
    a: "Every eligible account: one signed in with a verified, regular email address (not a temporary or forwarding one), one account per email address, with a limited number of new accounts per network and per day. An account without them can still buy credits. The Terms of Service have the details.",
    more: { href: "/terms", label: "Read the Terms of Service" },
  },
  {
    q: "Is a monthly pass a subscription?",
    a: `No. A pass is paid once and lasts ${passDays} days. There is no autopay and nothing renews by itself; buy another pass only if you want one. Buying one while a pass runs adds its credits and moves the end date.`,
  },
  {
    q: "What happens to credits I don't use?",
    a: `Daily credits reset at ${RESET_CLOCK}. Pass credits end with the pass. Top-up credits never expire.`,
  },
  {
    q: "Which credits are used first?",
    a: "Daily credits first, then pass credits, then top-up credits, so the ones that run out soonest go first.",
  },
  {
    q: "What if a run fails?",
    a: "The credits it held come back to your account by themselves. Daily credits come back on the same India day, and pass credits while the pass lasts. A dub into several languages is settled language by language, so only a language that fails gives its credits back.",
  },
  {
    q: "What if I stop a run?",
    a: "A run you stop or delete once its work has begun is charged in full, since the servers are already working on it. One you stop before that gives all its credits back. A transcription, script or translation that is cut off (you stop it, close the page or lose the connection) gives its credits back by itself.",
    more: { href: "/refund-policy#failed-runs", label: "Read the refund policy" },
  },
  {
    q: "Can I get my money back?",
    a: "A purchase can be refunded within 7 days if none of its credits have been used. Credits themselves have no cash value and can't be moved to another account. The refund policy has the details.",
  },
  {
    q: "How do I pay?",
    a: "Through Razorpay, in Indian rupees. You pay in Razorpay's own window, so frebies never sees your card or bank details.",
  },
];

/** A section of the page: its name and one line about it. */
function SectionHead({ id, title, children }: { id: string; title: string; children?: ReactNode }) {
  return (
    <div className="mb-6 text-center">
      <h2 id={id} className="text-[clamp(22px,2.2vw,26px)] font-semibold leading-[1.2] tracking-[-0.03em]">
        {title}
      </h2>
      {children ? <p className="mx-auto mt-2 max-w-[520px] text-balance text-[15px] leading-[1.5] text-muted">{children}</p> : null}
    </div>
  );
}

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
              {part ? <span className="block text-[13.5px] font-normal text-muted first-letter:uppercase">{part}</span> : null}
            </p>
            <div>
              <Price text={line.summary} />
              {EXAMPLES[line.tool]?.map((example) => (
                <p key={example.what} className="mt-1 text-[13.5px]">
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

const SECTION = "mt-20 scroll-mt-[calc(var(--fb-bar)+16px)]";

export default function PricingPage() {
  return (
    <div className="mx-auto max-w-[1120px] px-[var(--fb-pad)] pb-20 pt-[clamp(36px,7vh,72px)]">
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

      <header className="text-center">
        <h1 className="text-balance text-[clamp(32px,4.2vw,50px)] font-semibold leading-[1.08] tracking-[-0.045em]">
          {CREDITS_LIVE ? "Start free. Pay when you need more." : "AI tools, free for now"}
        </h1>
        {/* While credits are off the AI tools are free, within limits; then the daily credits. */}
        <p className="mx-auto mt-4 max-w-[660px] text-balance text-[16px] leading-[1.5] text-muted">
          {CREDITS_LIVE
            ? `The AI tools run on credits, and every eligible account gets ${DAILY_FREE_CREDITS} free ones a day.`
            : `They are free for signed-in accounts while we set up credits. After that you get ${DAILY_FREE_CREDITS} free credits a day, and these prices apply.`}
        </p>
      </header>

      <CreditOffers
        returnTo="/pricing"
        sectionClassName="first:mt-10 mt-20"
        passesHeading={null}
        topupsHeading={
          <SectionHead id="topups-title" title="Just need a few more?">
            Top-up credits never expire.
          </SectionHead>
        }
      />
      <p className="mt-5 text-center text-[13.5px] leading-[1.55] text-muted">
        Paid once through Razorpay, in Indian rupees. Nothing renews by itself. See{" "}
        <Link href="/refund-policy" className={TEXT_LINK}>refunds</Link> and{" "}
        <Link href="/terms" className={TEXT_LINK}>terms</Link>.
      </p>

      <section aria-labelledby="buys-title" className={SECTION}>
        <SectionHead id="buys-title" title="What will it cost?">
          Pick a job and drag. Every AI tool also shows its price before you run it.
        </SectionHead>
        <CostCalculator />
      </section>

      <section id="faq" aria-labelledby="faq-title" className={`${SECTION} mx-auto max-w-[760px]`}>
        <SectionHead id="faq-title" title="Questions" />
        <div className="divide-y divide-line border-y border-line">
          <Fold id="price-list" title="What does each tool cost, exactly?">
            <PriceList />
            <p className="border-t border-line pt-4 text-[13.5px]">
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
        </div>
      </section>

      <nav aria-label="Policies" className="mt-12 flex flex-wrap justify-center gap-x-6 gap-y-1 text-[13.5px] text-muted">
        {POLICIES.map((link) => (
          <Link key={link.href} href={link.href} className="py-1 transition-colors hover:text-ink">
            {link.label}
          </Link>
        ))}
      </nav>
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
