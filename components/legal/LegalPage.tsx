import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { JsonLd } from "@/components/seo/JsonLd";
import { MONTHLY_PLANS, TOPUP_PACKS, formatInr } from "@/lib/billing/catalog";
import { PRICE_TABLE, type PricedTool } from "@/lib/billing/prices";
import { DUB_REVOICE_PRICE, tools } from "@/lib/registry/tools";
import { breadcrumbJsonLd } from "@/lib/seo/schema";
import { CREDITS_LIVE, PAYMENTS_LIVE, POLICY_UPDATED, checkBusinessDetails, type Shown } from "@/lib/site/business";
import { Contents } from "./Contents";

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

/** Body text of a section: quiet, about 70 characters a line, underlined links. */
const PROSE = [
  "space-y-3.5 text-[15.5px] leading-[1.65] text-ink-2",
  "[&_strong]:font-semibold [&_strong]:text-ink",
  "[&_a]:text-ink [&_a]:underline [&_a]:decoration-faint/60 [&_a]:underline-offset-[3px] [&_a]:transition-colors",
  "[&_a:hover]:text-accent-text [&_a:hover]:decoration-current",
  "[&_code]:rounded-sm [&_code]:bg-hover [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-[0.88em]",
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
    <p className="font-semibold text-ink">Credits are not switched on yet</p>
    <p className="mt-1">
      Until they are, the AI tools are free for signed-in accounts within daily limits, and nothing can be bought. The
      credit and payment rules on this page start when we switch them on, and we will update this page before then.
    </p>
  </>
) : !PAYMENTS_LIVE ? (
  <>
    <p className="font-semibold text-ink">Payments are not open yet</p>
    <p className="mt-1">
      The daily free credits work as described below, but credits can&apos;t be bought yet. The rules about buying and
      refunds on this page start when we open payments, and we will update this page before then.
    </p>
  </>
) : undefined;

/**
 * The shared layout of the policy, contact and about pages, inside the app's shell: a title with the date
 * the text last changed, the sections, and a contents list that stays beside them on wide screens.
 */
export function LegalPage({
  title,
  path,
  intro,
  notice,
  sections,
  updated = POLICY_UPDATED,
}: {
  /** The page's one H1. */
  title: string;
  /** The page's own path, for the breadcrumb data. */
  path: string;
  intro?: ReactNode;
  /** A short note under the intro. */
  notice?: ReactNode;
  sections: LegalSection[];
  /** YYYY-MM-DD. */
  updated?: string;
}) {
  checkBusinessDetails();

  const contents = <Contents sections={sections.map(({ id, title: name }) => ({ id, title: name }))} />;

  return (
    <>
      <JsonLd
        data={{
          "@context": "https://schema.org",
          ...breadcrumbJsonLd([
            { name: "Home", path: "/" },
            { name: title, path },
          ]),
        }}
      />
      <div className="mx-auto grid max-w-[592px] px-4 pb-24 pt-8 sm:pt-12 xl:max-w-[964px] xl:grid-cols-[minmax(0,556px)_240px] xl:justify-between xl:px-8">
        <article className="min-w-0">
          <header>
            <h1 className="break-words text-[28px] font-semibold leading-[1.15] tracking-[-0.03em] sm:text-[34px]">{title}</h1>
            <p className="fb-num mt-2.5 text-[13.5px] text-faint">
              Last updated <time dateTime={updated}>{longDate(updated)}</time>
            </p>
            {intro ? <div className="mt-5 space-y-3 text-pretty text-[16.5px] leading-[1.6] text-muted">{intro}</div> : null}
            {notice ? (
              <div role="note" className="mt-6 rounded-xl border border-line bg-panel px-4 py-3.5 text-[14.5px] leading-[1.55] text-muted">
                {notice}
              </div>
            ) : null}
          </header>

          {/* Narrower screens: the contents fold away, so the first section is on the first screen. */}
          <details className="group mt-6 rounded-xl border border-line bg-panel xl:hidden">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between rounded-xl px-4 text-[14px] font-medium transition-colors hover:bg-hover [&::-webkit-details-marker]:hidden">
              On this page
              <ChevronDown size={17} aria-hidden className="text-faint transition-transform duration-150 group-open:rotate-180" />
            </summary>
            <nav aria-label="On this page" className="px-4 pb-4 pt-1">
              {contents}
            </nav>
          </details>

          {sections.map((section) => (
            <section
              key={section.id}
              id={section.id}
              aria-labelledby={`${section.id}-title`}
              className="scroll-mt-[calc(var(--fb-bar)+12px)] pt-11"
            >
              <h2 id={`${section.id}-title`} className="text-[20px] font-semibold leading-[1.3] tracking-[-0.02em]">
                {section.title}
              </h2>
              <div className={`mt-3 ${PROSE}`}>{section.content}</div>
            </section>
          ))}
        </article>

        <nav aria-label="On this page" className="max-xl:hidden">
          <div className="studio-rail sticky top-[calc(var(--fb-bar)+32px)] max-h-[calc(100dvh-var(--fb-bar)-64px)] overflow-y-auto">
            <p className="pb-2.5 text-[13px] font-semibold">On this page</p>
            {contents}
          </div>
        </nav>
      </div>
    </>
  );
}

/** A plain list with small round marks. */
export function Bullets({ items }: { items: ReactNode[] }) {
  return (
    <ul className="space-y-2">
      {items.map((item, index) => (
        <li key={index} className="relative pl-5">
          <span aria-hidden className="absolute left-1 top-[0.7em] h-[5px] w-[5px] rounded-full bg-faint" />
          {item}
        </li>
      ))}
    </ul>
  );
}

/**
 * A business detail in running text: the value, a link when `href` is given, or the development
 * placeholder in coral text. Renders nothing when the detail is left out.
 */
export function Detail({ value, href }: { value: Shown | null; href?: (text: string) => string }) {
  if (!value) return null;
  if (value.placeholder) return <span className="font-medium text-accent-text">{value.text}</span>;
  return href ? <a href={href(value.text)}>{value.text}</a> : <>{value.text}</>;
}

export const mailto = (email: string) => `mailto:${email}`;
export const tel = (phone: string) => `tel:${phone.replace(/[^\d+]/g, "")}`;

/** "a", "a and b", "a, b and c". */
export function andList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** Label and value rows, for addresses and contacts. Rows whose value is left out disappear. */
export function DetailList({
  rows,
}: {
  rows: { label: string; value: Shown | null; href?: (text: string) => string }[];
}) {
  const shown = rows.filter((row) => row.value);
  if (shown.length === 0) return null;
  return (
    <dl className="divide-y divide-line rounded-xl border border-line bg-panel">
      {shown.map((row) => (
        <div key={row.label} className="grid gap-0.5 px-4 py-3 text-[14.5px] leading-[1.55] sm:grid-cols-[128px_minmax(0,1fr)] sm:gap-6 sm:px-5">
          <dt className="text-muted max-sm:text-[13px]">{row.label}</dt>
          <dd className="fb-num min-w-0 break-words font-medium text-ink">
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
      <p className="text-[14px] text-muted">{PRICE_NOTES.join(" ")}</p>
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
      <div className="overflow-hidden rounded-xl border border-line bg-panel max-sm:hidden">
        <table className="w-full border-collapse text-left text-[14px] leading-[1.5]">
          <thead>
            <tr className="border-b border-line bg-canvas">
              {head.map((cell) => (
                <th key={cell} scope="col" className="px-4 py-2.5 align-bottom text-[13px] font-medium text-muted">
                  {cell}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index} className="border-line align-top [&+&]:border-t">
                {row.map((cell, at) => (
                  <td key={at} className={`px-4 py-3 ${at === 0 ? "font-medium text-ink" : ""}`}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="divide-y divide-line rounded-xl border border-line bg-panel sm:hidden">
        {rows.map((row, index) => (
          <div key={index} className="px-4 py-3.5 text-[14.5px] leading-[1.5]">
            <p className="font-medium text-ink">{row[0]}</p>
            <dl className="mt-2 space-y-1.5">
              {row.slice(1).map((cell, at) => (
                <div key={at}>
                  <dt className="text-[13px] text-muted">{head[at + 1]}</dt>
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
