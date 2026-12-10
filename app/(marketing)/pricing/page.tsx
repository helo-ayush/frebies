import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { Motion } from "@/components/ui";
import { JsonLd } from "@/components/seo/JsonLd";
import { CreditOffers } from "@/components/billing/CreditOffers";
import { PricingHeroActions } from "@/components/billing/PricingHeroActions";
import { RESET_CLOCK, creditWord } from "@/components/billing/format";
import { Footer } from "@/components/landing/site/Closing";
import { Nav } from "@/components/landing/site/Nav";
import { PRICE_NOTES } from "@/components/legal/LegalPage";
import { Sq } from "@/components/site/kit";
import { DAILY_FREE_CREDITS, MONTHLY_PLANS, TOPUP_PACKS } from "@/lib/billing/catalog";
import { FAIR_USE_LINES, FAIR_USE_RUNS_PER_DAY } from "@/lib/billing/fair-use";
import { PRICE_TABLE, dubCost, dubScriptCost, sttCost, ttsCost, upscaleCost, vocalCost } from "@/lib/billing/prices";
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
const EXAMPLES: { what: string; credits: number }[] = [
  { what: "Upscale a 1000 × 750 photo 2× (Fast)", credits: quickUpscale },
  { what: "Upscale a 1920 × 1080 frame to 4K (Best detail)", credits: upscaleCost({ mode: "best", outWidth: 3840, outHeight: 2160 }) },
  { what: "Take the vocals out of a 3½-minute song", credits: vocalCost({ durationSec: 210 }) },
  { what: "Turn a 1,200-character script into speech", credits: ttsCost({ characters: 1200, customVoice: false }) },
  { what: "Transcribe a 10-minute interview", credits: sttCost({ durationSec: 600 }) },
  { what: "Dub a 1-minute clip into one language", credits: dubCost({ durationSec: 60, languages: 1 }) },
];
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
        the <Link href="/refund-policy">refund policy</Link> and the <Link href="/terms">terms</Link>.
      </>
    ),
  },
];

const LINKS =
  "[&_a]:text-[var(--fb-ink)] [&_a]:underline [&_a]:decoration-[color:var(--fb-line-strong)] [&_a]:underline-offset-[3px] [&_a:hover]:text-[var(--fb-coral-deep)]";

function SectionHead({ id, label, title, children }: { id: string; label: string; title: string; children?: ReactNode }) {
  return (
    <div className="mb-8 grid gap-y-4 md:grid-cols-[38%_minmax(0,1fr)] md:gap-x-9">
      <div>
        <p className="fb-label flex items-center gap-3">
          <Sq />
          {label} //
        </p>
        <h2 id={id} className="fb-wide mt-5 text-[clamp(26px,3vw,46px)] !leading-[1.02]">
          {title}
        </h2>
      </div>
      {children ? <div className={`max-w-[640px] self-end text-[16px] leading-[1.55] text-[#3d3c41] ${LINKS}`}>{children}</div> : null}
    </div>
  );
}

export default function PricingPage() {
  return (
    <Motion>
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
      <Nav home={false} />
      <main className="pt-[var(--fb-nav)]">
        {/* Hero: the daily credits, and what a credit buys */}
        <header className="px-[var(--fb-pad)] pb-[clamp(48px,6vw,96px)] pt-[clamp(44px,6.5vw,104px)]">
          <p className="fb-label flex items-center gap-3">
            <Sq />
            Pricing //
          </p>
          {/* The hero leads with the offer that holds today: free AI tools while credits are off, then the daily credits. */}
          <h1 className="fb-wide mt-6 max-w-[14ch] text-[clamp(34px,8vw,48px)] !leading-[0.98] md:text-[clamp(48px,6vw,96px)]">
            {CREDITS_LIVE ? `${DAILY_FREE_CREDITS} free credits every day` : "AI tools, free for now"}
          </h1>
          {CREDITS_LIVE ? (
            <p className="mt-7 max-w-[720px] text-[clamp(17px,1.3vw,20px)] leading-[1.5] text-[#3d3c41]">
              Every eligible account gets them, every day. They refill at {RESET_CLOCK} and don&apos;t pile up. The{" "}
              {freeCount} free tools need no credits and no account at all.
            </p>
          ) : (
            <p className="mt-7 max-w-[720px] text-[clamp(17px,1.3vw,20px)] leading-[1.5] text-[#3d3c41]">
              While we set up credits, the AI tools are free for signed-in accounts, within daily limits. After that, every
              eligible account gets {DAILY_FREE_CREDITS} free credits a day, and the prices below apply. The {freeCount} free
              tools need no credits and no account at all.
            </p>
          )}
          <PricingHeroActions />
        </header>

        <section aria-labelledby="buys-title" className="mx-[var(--fb-pad)] border-t border-[var(--fb-line)] py-[clamp(40px,5vw,72px)]">
          <SectionHead id="buys-title" label="What a credit buys" title="One price per run, on the button">
            <p>
              Each AI tool shows its price on the run button before anything starts. {DAILY_FREE_CREDITS} daily credits are,
              for example, {dailyUpscales} quick upscales or {dailyMinutes} minutes of transcription.
            </p>
          </SectionHead>
          <div className="grid gap-x-9 gap-y-10 md:grid-cols-[38%_minmax(0,1fr)]">
            <ul aria-label="Examples" className="border-t border-[var(--fb-line-strong)]">
              {EXAMPLES.map((example) => (
                <li key={example.what} className="flex items-baseline justify-between gap-4 border-b border-[var(--fb-line)] py-3.5 text-[15.5px]">
                  <span>{example.what}</span>
                  <span className="fb-num shrink-0 font-semibold">{creditWord(example.credits)}</span>
                </li>
              ))}
              <li className="py-3 text-[13.5px] leading-[1.45] text-[var(--fb-muted)]">
                A dub costs {creditWord(dubMinute)} a minute for each language. Reading and editing a dub&apos;s script before it
                is voiced adds {creditWord(scriptMinute)} a minute.
              </li>
            </ul>
            <div>
              <table className="w-full border-collapse text-left text-[15px]">
                <caption className="sr-only">Prices of the AI tools</caption>
                <thead>
                  <tr className="border-b border-[var(--fb-line-strong)]">
                    <th scope="col" className="fb-label py-3 pr-4 font-normal">
                      Tool
                    </th>
                    <th scope="col" className="fb-label py-3 font-normal">
                      Price
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {PRICE_TABLE.map((line) => (
                    <tr key={line.tool} className="border-b border-[var(--fb-line)] align-top">
                      <th scope="row" className="py-3.5 pr-4 font-semibold">
                        {line.name}
                      </th>
                      <td className="py-3.5 text-[#3d3c41]">{line.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-4 text-[13.5px] leading-[1.45] text-[var(--fb-muted)]">{PRICE_NOTES.join(" ")}</p>
            </div>
          </div>
        </section>

        <CreditOffers
          returnTo="/pricing"
          className="mx-[var(--fb-pad)]"
          sectionClassName="border-t border-[var(--fb-line)] py-[clamp(40px,5vw,72px)]"
          passesHeading={
            <SectionHead id="passes-title" label="Monthly passes" title="A month of credits, paid once">
              <p>
                A pass lasts {passDays} days from the day you buy it. You pay once, with no autopay, and nothing renews by
                itself. Pass credits end with the pass{passesCheaper ? " and cost less each than top-up credits" : ""}.
              </p>
            </SectionHead>
          }
          topupsHeading={
            <SectionHead id="topups-title" label="Top-ups" title="Credits that never expire">
              <p>For the odd big job. Top-up credits stay in your account until you use them.</p>
            </SectionHead>
          }
        />

        <section aria-labelledby="rules-title" className="mx-[var(--fb-pad)] border-t border-[var(--fb-line)] py-[clamp(40px,5vw,72px)]">
          <SectionHead id="rules-title" label="The rules" title="How credits work" />
          <ol className="grid border-t border-[var(--fb-line-strong)] md:grid-cols-3">
            {RULES.map((rule, index) => (
              <li key={rule.title} className="border-b border-[var(--fb-line)] py-6 md:border-b-0 md:border-r md:px-6 md:first:pl-0 md:last:border-r-0">
                <p className="fb-num text-[13px] text-[var(--fb-muted)]">0{index + 1}</p>
                <h3 className="mt-3 text-[18px] font-semibold">{rule.title}</h3>
                <p className={`mt-2 text-[15.5px] leading-[1.55] text-[#3d3c41] ${LINKS}`}>{rule.body}</p>
              </li>
            ))}
          </ol>
          <p className={`mt-6 text-[14px] text-[var(--fb-muted)] ${LINKS}`}>
            Payments go through Razorpay in Indian rupees. Read the <Link href="/refund-policy">refund policy</Link> and the{" "}
            <Link href="/terms">terms of service</Link> before you buy.
          </p>
        </section>

        <section id="daily-limits" aria-labelledby="limits-title" className="mx-[var(--fb-pad)] scroll-mt-[calc(var(--fb-nav)+16px)] border-t border-[var(--fb-line)] py-[clamp(40px,5vw,72px)]">
          <SectionHead id="limits-title" label="Fair use" title="Daily limits">
            <p>
              Each AI tool has a daily limit, whatever your credits, so no one account can take the shared servers for itself.
              A limit fills up again bit by bit over 24 hours, and a run it stops is not charged.
            </p>
            <table className="mt-6 w-full border-collapse text-left text-[15px]">
              <caption className="sr-only">Daily limits of the AI tools</caption>
              <thead>
                <tr className="border-b border-[var(--fb-line-strong)]">
                  <th scope="col" className="fb-label py-3 pr-4 font-normal">
                    Tool
                  </th>
                  <th scope="col" className="fb-label py-3 font-normal">
                    Limit
                  </th>
                </tr>
              </thead>
              <tbody>
                {FAIR_USE_LINES.map((line) => (
                  <tr key={line.kind} className="border-b border-[var(--fb-line)] align-top">
                    <th scope="row" className="py-3.5 pr-4 font-semibold text-[var(--fb-ink)]">
                      {line.name}
                    </th>
                    <td className="py-3.5">{line.limit}</td>
                  </tr>
                ))}
                <tr className="border-b border-[var(--fb-line)] align-top">
                  <th scope="row" className="py-3.5 pr-4 font-semibold text-[var(--fb-ink)]">
                    Every AI tool
                  </th>
                  <td className="py-3.5">{FAIR_USE_RUNS_PER_DAY} runs a day, retries included</td>
                </tr>
              </tbody>
            </table>
          </SectionHead>
        </section>

        <section id="faq" aria-labelledby="faq-title" className="px-[var(--fb-pad)] py-[clamp(64px,8vw,130px)]">
          <div className="grid gap-y-10 md:grid-cols-[38%_minmax(0,1fr)]">
            <h2 id="faq-title" className="fb-wide fb-title">
              Questions
            </h2>
            <div className="border-t border-[var(--fb-line-strong)]">
              {FAQ.map((item) => (
                <details key={item.q} className="group border-b border-[var(--fb-line)]">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-6 py-6 text-[18px] font-medium transition-colors hover:text-[var(--fb-coral)] md:text-[20px]">
                    {item.q}
                    <span className="fb-plus grid h-9 w-9 shrink-0 place-items-center bg-[var(--fb-panel)] text-[var(--fb-ink)] transition-all duration-300">
                      <svg aria-hidden width="13" height="13" viewBox="0 0 13 13" stroke="currentColor" strokeWidth="1.6">
                        <path d="M6.5 0v13M0 6.5h13" />
                      </svg>
                    </span>
                  </summary>
                  <p className="fb-body max-w-[640px] pb-8">
                    {item.a}
                    {item.more ? (
                      <>
                        {" "}
                        <Link
                          href={item.more.href}
                          className="font-semibold text-[var(--fb-ink)] underline decoration-[color:var(--fb-line-strong)] underline-offset-[3px] hover:text-[var(--fb-coral-deep)]"
                        >
                          {item.more.label}
                        </Link>
                      </>
                    ) : null}
                  </p>
                </details>
              ))}
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </Motion>
  );
}
