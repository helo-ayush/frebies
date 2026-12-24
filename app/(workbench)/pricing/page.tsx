import type { Metadata } from "next";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { JsonLd } from "@/components/seo/JsonLd";
import { CreditOffers } from "@/components/billing/CreditOffers";
import { PricingHeroActions } from "@/components/billing/PricingHeroActions";
import { RESET_CLOCK, creditWord } from "@/components/billing/format";
import { TEXT_LINK } from "@/components/billing/styles";
import { AppIcon } from "@/components/icons/AppIcon";
import { PRICE_NOTES } from "@/components/legal/LegalPage";
import { DAILY_FREE_CREDITS, MONTHLY_PLANS, TOPUP_PACKS } from "@/lib/billing/catalog";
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
/** The tool page each priced or limited thing belongs to, for its icon. */
const TOOL_PATH: Record<string, string> = {
  upscale: "/image/upscaler",
  vocal: "/audio/vocal-remover",
  tts: "/audio/text-to-speech",
  stt: "/audio/speech-to-text",
  "dub-script": "/video/dubbing",
  dub: "/video/dubbing",
  "dub-revoice": "/video/dubbing",
  transcribe: "/video/dubbing",
};
const dailyUpscales = Math.floor(DAILY_FREE_CREDITS / quickUpscale);
const dailyMinutes = Math.floor(DAILY_FREE_CREDITS / sttMinute);
const scriptMinute = dubScriptCost({ durationSec: 60 });
const dubMinute = dubCost({ durationSec: 60, languages: 1 });
/** Every pass gives credits for less than any top-up (said only while the catalog makes it true). */
const passesCheaper =
  Math.max(...MONTHLY_PLANS.map((p) => p.pricePaise / p.credits)) < Math.min(...TOPUP_PACKS.map((p) => p.pricePaise / p.credits));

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

const RULES: { title: string; body: ReactNode }[] = [
  {
    title: "Spending order",
    body: <>Daily credits go first, then pass credits, then top-ups. The ones that run out soonest are used first.</>,
  },
  {
    title: "Failed runs come back",
    body: (
      <>
        Every AI tool shows its price on the run button before it starts. If a run fails, its credits return to your account
        by themselves.
      </>
    ),
  },
  {
    title: "No cash value",
    body: (
      <>
        Credits can&apos;t be cashed out or moved to another account. Unused purchases can be refunded within 7 days: see
        the <Link href="/refund-policy" className={TEXT_LINK}>refund policy</Link> and the{" "}
        <Link href="/terms" className={TEXT_LINK}>terms</Link>.
      </>
    ),
  },
];

/** A section of the page: its name, a line about it, then its content. */
function SectionHead({ id, title, children }: { id: string; title: string; children?: ReactNode }) {
  return (
    <div className="mb-4 max-w-[680px]">
      <h2 id={id} className="text-[20px] font-semibold tracking-[-0.015em]">
        {title}
      </h2>
      {children ? <p className="mt-1 text-[14.5px] leading-[1.5] text-muted">{children}</p> : null}
    </div>
  );
}

const CARD = "rounded-xl border border-line bg-panel";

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

const HEAD = "py-3 text-[13px] font-medium text-faint";

/** Every AI tool: its price, and what a real run comes to. Each row stacks on phones. */
function CostTable() {
  return (
    <div className={CARD}>
      <table className="w-full border-collapse text-left text-[14px] leading-[1.5] max-md:block">
        <caption className="sr-only">Prices of the AI tools</caption>
        <thead className="max-md:sr-only">
          <tr className="border-b border-line">
            <th scope="col" className={`${HEAD} pl-5`}>Tool</th>
            <th scope="col" className={HEAD}>Price</th>
            <th scope="col" className={`${HEAD} pr-5`}>For example</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line max-md:block">
          {PRICE_TABLE.map((line) => {
            const [name, part] = line.name.split(": ");
            const examples = EXAMPLES[line.tool];
            return (
              <tr key={line.tool} className="align-top max-md:block max-md:px-4 max-md:py-4">
                <th scope="row" className="font-normal max-md:block md:w-[30%] md:py-4 md:pl-5 md:pr-6">
                  <span className="flex items-start gap-3">
                    <AppIcon path={TOOL_PATH[line.tool]} className="mt-px shrink-0 text-muted" />
                    <span className="min-w-0">
                      <span className="block font-semibold leading-5">{name}</span>
                      {part ? <span className="block text-[13px] leading-5 text-muted first-letter:uppercase">{part}</span> : null}
                    </span>
                  </span>
                </th>
                <td
                  colSpan={examples ? undefined : 2}
                  className="leading-5 text-ink-2 max-md:mt-2.5 max-md:block md:w-[36%] md:py-4 md:pr-8"
                >
                  <Price text={line.summary} />
                </td>
                {examples ? (
                  <td className="text-muted max-md:mt-2 max-md:block md:py-4 md:pr-5">
                    {examples.map((example) => (
                      <span key={example.what} className="flex items-baseline justify-between gap-4 text-[13.5px] leading-5 [&+&]:mt-1">
                        <span>{example.what}</span>
                        <span className="fb-num shrink-0 font-semibold text-ink">{creditWord(example.credits)}</span>
                      </span>
                    ))}
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const LIMITS: { key: string; name: string; text: string }[] = [
  ...FAIR_USE_LINES.map((line) => ({ key: line.kind as string, name: line.name, text: line.limit })),
  { key: "all", name: "Every AI tool", text: `${FAIR_USE_RUNS_PER_DAY} runs a day, retries included` },
];

const SECTION = "mt-16 scroll-mt-[calc(var(--fb-bar)+16px)]";

export default function PricingPage() {
  return (
    <div className="mx-auto max-w-[1000px] px-[var(--fb-pad)] pb-20 pt-[clamp(28px,5vh,56px)]">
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

      <header className="flex flex-wrap items-end justify-between gap-x-8 gap-y-6">
        <div>
        {/* The page leads with the offer that holds today: free AI tools while credits are off, then the daily credits. */}
        <h1 className="text-[clamp(28px,3vw,36px)] font-semibold leading-[1.15] tracking-[-0.03em]">
          {CREDITS_LIVE ? `${DAILY_FREE_CREDITS} free credits every day` : "AI tools, free for now"}
        </h1>
        {CREDITS_LIVE ? (
          <p className="mt-2.5 max-w-[560px] text-[15px] leading-[1.55] text-muted">
            Every eligible account gets them, every day. They refill at {RESET_CLOCK} and don&apos;t pile up. The {freeCount}{" "}
            free tools need no credits and no account at all.
          </p>
        ) : (
          <p className="mt-2.5 max-w-[560px] text-[15px] leading-[1.55] text-muted">
            While we set up credits, the AI tools are free for signed-in accounts, within daily limits. After that, every
            eligible account gets {DAILY_FREE_CREDITS} free credits a day, and the prices below apply. The {freeCount} free
            tools need no credits and no account at all.
          </p>
        )}
        </div>
        <PricingHeroActions />
      </header>

      <CreditOffers
        returnTo="/pricing"
        sectionClassName="mt-14"
        passesHeading={
          <SectionHead id="passes-title" title="Monthly passes">
            A pass lasts {passDays} days from the day you buy it. You pay once, with no autopay, and nothing renews by itself.
            Pass credits end with the pass{passesCheaper ? " and cost less each than top-up credits" : ""}.
          </SectionHead>
        }
        topupsHeading={
          <SectionHead id="topups-title" title="Top-ups">
            Credits that never expire, for the odd big job. They stay in your account until you use them.
          </SectionHead>
        }
      />

      <section aria-labelledby="buys-title" className={SECTION}>
        <SectionHead id="buys-title" title="What each tool costs">
          Each AI tool shows its price on the run button before anything starts. {DAILY_FREE_CREDITS} daily credits are, for
          example, {dailyUpscales} quick upscales or {dailyMinutes} minutes of transcription.
        </SectionHead>
        <CostTable />
        <p className="mt-3.5 text-[13px] leading-[1.55] text-faint">
          {PRICE_NOTES.join(" ")} A dub costs {creditWord(dubMinute)} a minute for each language. Reading and editing a
          dub&apos;s script before it is voiced adds {creditWord(scriptMinute)} a minute.
        </p>
      </section>

      <section id="daily-limits" aria-labelledby="limits-title" className={SECTION}>
        <SectionHead id="limits-title" title="Daily limits">
          Each AI tool has a daily limit, whatever your credits, so no one account can take the shared servers for itself. A
          limit fills up again bit by bit over 24 hours, and a run it stops is not charged.
        </SectionHead>
        <ul className="grid gap-px overflow-hidden rounded-xl border border-line bg-line sm:grid-cols-2 lg:grid-cols-3">
          {LIMITS.map((limit) => (
            <li key={limit.key} className="flex items-start gap-3 bg-panel px-4 py-4 sm:px-5">
              <AppIcon path={TOOL_PATH[limit.key] ?? ""} className="mt-px shrink-0 text-muted" />
              <span className="min-w-0">
                <span className="block text-[14px] font-semibold leading-5">{limit.name}</span>
                <span className="fb-num block text-[13px] leading-[1.45] text-muted">{limit.text}</span>
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="rules-title" className={SECTION}>
        <SectionHead id="rules-title" title="How credits work" />
        <ul className={`grid divide-line max-md:divide-y md:grid-cols-3 md:divide-x ${CARD}`}>
          {RULES.map((rule) => (
            <li key={rule.title} className="p-5">
              <h3 className="text-[14px] font-semibold">{rule.title}</h3>
              <p className="mt-1 text-[13.5px] leading-[1.55] text-muted">{rule.body}</p>
            </li>
          ))}
        </ul>
        <p className="mt-3.5 text-[13px] leading-[1.55] text-faint">
          Payments go through Razorpay in Indian rupees. Read the{" "}
          <Link href="/refund-policy" className={TEXT_LINK}>refund policy</Link> and the{" "}
          <Link href="/terms" className={TEXT_LINK}>terms of service</Link> before you buy.
        </p>
      </section>

      <section id="faq" aria-labelledby="faq-title" className={SECTION}>
        <SectionHead id="faq-title" title="Questions" />
        <div className={`divide-y divide-line ${CARD} px-4 sm:px-5`}>
          {FAQ.map((item) => (
            <details key={item.q} className="group">
              <summary className="flex min-h-[52px] cursor-pointer list-none items-center justify-between gap-5 rounded-md py-3 text-[14.5px] font-medium [&::-webkit-details-marker]:hidden">
                {item.q}
                <ChevronDown
                  size={17}
                  aria-hidden
                  className="shrink-0 text-faint transition-transform duration-200 group-open:rotate-180 group-hover:text-ink"
                />
              </summary>
              <p className="max-w-[680px] pb-4 text-[14px] leading-[1.6] text-muted">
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
            </details>
          ))}
        </div>
      </section>

      <nav aria-label="Policies" className="mt-10 flex flex-wrap gap-x-5 gap-y-1 text-[13.5px] text-muted">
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
