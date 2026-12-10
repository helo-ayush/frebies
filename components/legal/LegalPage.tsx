import type { ReactNode } from "react";
import { Motion } from "@/components/ui";
import { Footer } from "@/components/landing/site/Closing";
import { Nav } from "@/components/landing/site/Nav";
import { Sq } from "@/components/site/kit";
import { JsonLd } from "@/components/seo/JsonLd";
import { MONTHLY_PLANS, TOPUP_PACKS, formatInr } from "@/lib/billing/catalog";
import { PRICE_TABLE, type PricedTool } from "@/lib/billing/prices";
import { DUB_REVOICE_PRICE, tools } from "@/lib/registry/tools";
import { breadcrumbJsonLd } from "@/lib/seo/schema";
import { CREDITS_LIVE, PAYMENTS_LIVE, POLICY_UPDATED, checkBusinessDetails, type Shown } from "@/lib/site/business";

export type LegalSection = {
  /** Anchor for the section, also used by the contents list. */
  id: string;
  title: string;
  content: ReactNode;
};

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** "2026-12-10" as "10 December 2026", the same on every machine. */
function longDate(iso: string): string {
  const [year, month, day] = iso.split("-").map(Number);
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Body text of a section: readable measure, ink links with a hairline underline that turns coral. */
const PROSE = [
  "mt-5 max-w-[720px] space-y-4 text-[16px] leading-[1.62] text-[#3d3c41]",
  "[&_strong]:font-semibold [&_strong]:text-[var(--fb-ink)]",
  "[&_a]:text-[var(--fb-ink)] [&_a]:underline [&_a]:decoration-[color:var(--fb-line-strong)] [&_a]:underline-offset-[3px]",
  "[&_a:hover]:text-[var(--fb-coral-deep)] [&_a:hover]:decoration-[color:var(--fb-coral)]",
].join(" ");

/** The paid tools' names as the site lists them, so the policies call each tool by the same name. */
const nameOf = (path: string, fallback: string) => tools.find((tool) => tool.path === path)?.name ?? fallback;
export const AI_TOOL = {
  upscaler: nameOf("/image/upscaler", "Image Upscaler"),
  vocal: nameOf("/audio/vocal-remover", "Vocal Remover"),
  tts: nameOf("/audio/text-to-speech", "Text to Speech"),
  stt: nameOf("/audio/speech-to-text", "Speech to Text"),
  dub: nameOf("/video/dubbing", "AI Dubbing Studio"),
} as const;

/**
 * The note at the top of the pages that describe credits and payments, while they are not switched on
 * (CREDITS_LIVE and PAYMENTS_LIVE in lib/site/business.ts). Undefined once both are.
 */
export const creditsNotice: ReactNode | undefined = !CREDITS_LIVE ? (
  <>
    <p className="fb-label">Credits are not switched on yet</p>
    <p className="mt-2">
      Until they are, the AI tools are free for signed-in accounts within daily limits, and nothing can be bought. The
      credit and payment rules on this page start when we switch them on, and we will update this page before then.
    </p>
  </>
) : !PAYMENTS_LIVE ? (
  <>
    <p className="fb-label">Payments are not open yet</p>
    <p className="mt-2">
      The daily free credits work as described below, but credits can&apos;t be bought yet. The rules about buying and
      refunds on this page start when we open payments, and we will update this page before then.
    </p>
  </>
) : undefined;

/**
 * The shared layout of the policy, contact and about pages: the landing page's bar and footer, a title
 * block with the date the text last changed, a contents list, and numbered sections on hairlines.
 */
export function LegalPage({
  label,
  title,
  path,
  intro,
  notice,
  sections,
  updated = POLICY_UPDATED,
}: {
  /** Small label above the title, such as "Legal" or "Company". */
  label: string;
  /** The page's one H1. */
  title: string;
  /** The page's own path, for the breadcrumb data. */
  path: string;
  intro?: ReactNode;
  /** A short note under the intro, on a light panel with a coral edge. */
  notice?: ReactNode;
  sections: LegalSection[];
  /** YYYY-MM-DD. */
  updated?: string;
}) {
  checkBusinessDetails();

  const contents = (
    <ol className="space-y-2.5">
      {sections.map((section, index) => (
        <li key={section.id}>
          <a
            href={`#${section.id}`}
            className="group flex gap-3 text-[14.5px] leading-[1.35] transition-colors hover:text-[var(--fb-coral-deep)]"
          >
            <span className="fb-num w-5 shrink-0 text-[12.5px] leading-[1.6] text-[var(--fb-muted)] group-hover:text-[var(--fb-coral-deep)]">
              {pad(index + 1)}
            </span>
            {section.title}
          </a>
        </li>
      ))}
    </ol>
  );

  return (
    <Motion>
      <JsonLd
        data={{
          "@context": "https://schema.org",
          ...breadcrumbJsonLd([
            { name: "Home", path: "/" },
            { name: title, path },
          ]),
        }}
      />
      <Nav home={false} />
      <main className="pt-[var(--fb-nav)]">
        <header className="px-[var(--fb-pad)] pb-[clamp(40px,5vw,72px)] pt-[clamp(44px,6.5vw,104px)]">
          <p className="fb-label flex items-center gap-3">
            <Sq />
            {label} //
          </p>
          <h1 className="fb-wide mt-6 max-w-[16ch] break-words text-[clamp(26px,7.4vw,40px)] md:text-[clamp(40px,5.2vw,84px)]">
            {title}
          </h1>
          <p className="fb-label mt-6">
            Last updated <time dateTime={updated}>{longDate(updated)}</time>
          </p>
          {intro ? (
            <div className="mt-8 max-w-[760px] space-y-4 text-[clamp(17px,1.3vw,20px)] leading-[1.5] text-[#3d3c41]">{intro}</div>
          ) : null}
          {notice ? (
            <div
              role="note"
              className="mt-7 max-w-[760px] border border-l-[3px] border-[var(--fb-line-strong)] border-l-[var(--fb-coral)] bg-[var(--fb-panel)] px-5 py-4 text-[16px] leading-[1.55] text-[var(--fb-ink)] sm:px-6"
            >
              {notice}
            </div>
          ) : null}
        </header>

        <div className="mx-[var(--fb-pad)] border-t border-[var(--fb-line)]">
          <div className="grid grid-cols-1 md:grid-cols-[minmax(200px,22%)_minmax(0,1fr)]">
            {/* Phones: the contents fold away, so the first section is on the first screen. */}
            <details className="group border-b border-[var(--fb-line)] md:hidden">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-6 py-5">
                <span className="fb-label">
                  On this page <span className="fb-num">({sections.length})</span>
                </span>
                <span className="fb-plus grid h-8 w-8 shrink-0 place-items-center bg-[var(--fb-panel)] text-[var(--fb-ink)] transition-colors">
                  <svg aria-hidden width="12" height="12" viewBox="0 0 13 13" stroke="currentColor" strokeWidth="1.6">
                    <path d="M6.5 0v13M0 6.5h13" />
                  </svg>
                </span>
              </summary>
              <nav aria-label="On this page" className="pb-6">
                {contents}
              </nav>
            </details>
            <nav aria-label="On this page" className="border-r border-[var(--fb-line)] max-md:hidden">
              <div className="py-7 md:sticky md:top-[calc(var(--fb-nav)+8px)] md:pr-6">
                <p className="fb-label">On this page</p>
                <div className="mt-4">{contents}</div>
              </div>
            </nav>

            <div className="min-w-0 pb-[clamp(64px,8vw,128px)] md:pl-[clamp(24px,3vw,48px)]">
              {sections.map((section, index) => (
                <section
                  key={section.id}
                  id={section.id}
                  aria-labelledby={`${section.id}-title`}
                  className="scroll-mt-[calc(var(--fb-nav)+16px)] border-b border-[var(--fb-line)] py-9 last:border-b-0 md:py-11"
                >
                  <h2 id={`${section.id}-title`} className="fb-wide flex items-baseline gap-4 text-[clamp(20px,1.85vw,30px)] !leading-[1.08]">
                    <span aria-hidden className="fb-num shrink-0 font-sans text-[13px] font-normal tracking-normal text-[var(--fb-muted)]">
                      {pad(index + 1)}
                    </span>
                    <span>{section.title}</span>
                  </h2>
                  <div className={PROSE}>{section.content}</div>
                </section>
              ))}
            </div>
          </div>
        </div>
      </main>
      <Footer />
    </Motion>
  );
}

/** A list with the coral square marks of the landing page. */
export function Bullets({ items }: { items: ReactNode[] }) {
  return (
    <ul className="space-y-2">
      {items.map((item, index) => (
        <li key={index} className="relative pl-5">
          <span aria-hidden className="absolute left-0 top-[0.66em] h-[6px] w-[6px] bg-[var(--fb-coral)]" />
          {item}
        </li>
      ))}
    </ul>
  );
}

/**
 * A business detail in running text: the value, a link when `href` is given, or the development
 * placeholder in coral. Renders nothing when the detail is left out.
 */
export function Detail({ value, href }: { value: Shown | null; href?: (text: string) => string }) {
  if (!value) return null;
  if (value.placeholder) return <span className="font-medium text-[var(--fb-coral-deep)]">{value.text}</span>;
  return href ? <a href={href(value.text)}>{value.text}</a> : <>{value.text}</>;
}

export const mailto = (email: string) => `mailto:${email}`;
export const tel = (phone: string) => `tel:${phone.replace(/[^\d+]/g, "")}`;

/** "a", "a and b", "a, b and c". */
export function andList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** Label and value rows on hairlines, for addresses and contacts. Rows whose value is left out disappear. */
export function DetailList({
  rows,
}: {
  rows: { label: string; value: Shown | null; href?: (text: string) => string }[];
}) {
  const shown = rows.filter((row) => row.value);
  if (shown.length === 0) return null;
  return (
    <dl className="border-t border-[var(--fb-line-strong)]">
      {shown.map((row) => (
        <div key={row.label} className="grid gap-1 border-b border-[var(--fb-line)] py-3.5 sm:grid-cols-[180px_minmax(0,1fr)] sm:gap-6">
          <dt className="fb-label !leading-[1.6]">{row.label}</dt>
          <dd className="text-[16px] text-[var(--fb-ink)]">
            <Detail value={row.value} href={row.href} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Every credit pack and monthly pass with its price, straight from the catalog. */
export function OffersTable() {
  const credits = (n: number) => n.toLocaleString("en-IN");
  return (
    <LegalTable
      head={["What you buy", "Price", "Credits", "Credits expire"]}
      rows={[
        ...TOPUP_PACKS.map((pack) => ["Top-up pack", formatInr(pack.pricePaise), credits(pack.credits), "Never"]),
        ...MONTHLY_PLANS.map((plan) => [
          `${plan.name} monthly pass`,
          formatInr(plan.pricePaise),
          credits(plan.credits),
          `When the pass ends, ${plan.days} days after purchase`,
        ]),
      ]}
    />
  );
}

/** The small print of the price table (lib/billing/prices.ts): started minutes and characters, and dub re-voices. */
export const PRICE_NOTES: readonly string[] = [
  `Minutes count as started minutes: 61 seconds costs the same as 2 minutes. ${AI_TOOL.tts} counts started blocks of 500 characters.`,
  `Changing lines of a finished dub: ${DUB_REVOICE_PRICE}.`,
];

/** What each AI run costs in credits, straight from the price table the server charges by. */
export function PriceTable() {
  const names: Partial<Record<PricedTool, string>> = {
    upscale: AI_TOOL.upscaler,
    vocal: AI_TOOL.vocal,
    tts: AI_TOOL.tts,
    stt: AI_TOOL.stt,
    "dub-script": `${AI_TOOL.dub}: transcript and translation`,
    dub: `${AI_TOOL.dub}: the dub`,
    "dub-revoice": `${AI_TOOL.dub}: voicing changed lines again`,
  };
  return (
    <>
      <LegalTable head={["Tool", "Price in credits"]} rows={PRICE_TABLE.map((line) => [names[line.tool] ?? line.name, line.summary])} />
      <p className="text-[14.5px] text-[var(--fb-muted)]">{PRICE_NOTES.join(" ")}</p>
    </>
  );
}

/**
 * A small table on hairlines (who processes what, prices). On phones each row becomes a block of
 * label and value lines, so no column is hidden off to the side.
 */
export function LegalTable({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <>
      <div className="max-w-full overflow-x-auto max-sm:hidden">
        <table className="w-full min-w-[560px] border-collapse text-left text-[15px] leading-[1.5]">
          <thead>
            <tr className="border-b border-[var(--fb-line-strong)]">
              {head.map((cell) => (
                <th key={cell} scope="col" className="fb-label py-3 pr-5 align-bottom font-normal">
                  {cell}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index} className="border-b border-[var(--fb-line)] align-top">
                {row.map((cell, at) => (
                  <td key={at} className={`py-3.5 pr-5 ${at === 0 ? "font-medium text-[var(--fb-ink)]" : ""}`}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="border-t border-[var(--fb-line-strong)] sm:hidden">
        {rows.map((row, index) => (
          <div key={index} className="border-b border-[var(--fb-line)] py-3.5 text-[15px] leading-[1.5]">
            <p className="font-medium text-[var(--fb-ink)]">{row[0]}</p>
            <dl className="mt-2 space-y-1.5">
              {row.slice(1).map((cell, at) => (
                <div key={at}>
                  <dt className="fb-label !text-[12px]">{head[at + 1]}</dt>
                  <dd>{cell}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </>
  );
}
