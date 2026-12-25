import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Clay } from "@/components/clay/Clay";
import { JsonLd } from "@/components/seo/JsonLd";
import { MONTHLY_PLANS, TOPUP_PACKS, formatInr } from "@/lib/billing/catalog";
import { PRICE_TABLE, type PricedTool } from "@/lib/billing/prices";
import { DUB_REVOICE_PRICE, tools } from "@/lib/registry/tools";
import { breadcrumbJsonLd } from "@/lib/seo/schema";
import { CREDITS_LIVE, PAYMENTS_LIVE, POLICY_UPDATED, checkBusinessDetails, type Shown } from "@/lib/site/business";
import { Contents } from "./Contents";
import "./legal.css";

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

/** Each page's room and object: a letter to write to us, papers under a seal, the coin that comes back. */
const LOOKS: Record<string, { room: string; object: string }> = {
  "/about": { room: "video", object: "catcher" },
  "/contact": { room: "audio", object: "letter" },
  "/terms": { room: "document", object: "shield" },
  "/privacy": { room: "video", object: "key" },
  "/refund-policy": { room: "audio", object: "coin" },
  "/shipping-policy": { room: "document", object: "letter" },
};

/**
 * The shared layout of the policy, contact and about pages, inside the app's shell: a colour room with
 * the title, the date the text last changed and one object, then the sections with a contents list beside them on wide screens.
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

  const look = LOOKS[path] ?? LOOKS["/about"];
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
      <div className="lg-page">
        <header data-room={look.room} data-clay-area className="lg-room in-room">
          <Clay name={look.object} eager lively playable />
          <h1 className="app-h1">{title}</h1>
          {intro ? <div className="lg-intro">{intro}</div> : null}
          <p className="lg-date">
            Last updated <time dateTime={updated}>{longDate(updated)}</time>
          </p>
        </header>

        <div className="lg-body">
          <nav aria-label="On this page" className="max-[1100px]:hidden">
            <div className="lg-list">{contents}</div>
          </nav>

          <article className="lg-text">
            {/* Narrower screens: the contents fold away, so the first section is on the first screen. */}
            <details className="group mb-8 rounded-2xl bg-hover min-[1101px]:hidden">
              <summary className="flex min-h-[52px] cursor-pointer list-none items-center justify-between rounded-2xl px-5 text-[16px] font-medium text-ink [&::-webkit-details-marker]:hidden">
                On this page
                <ChevronDown size={19} strokeWidth={1.7} aria-hidden className="text-muted transition-transform duration-200 group-open:rotate-180" />
              </summary>
              <nav aria-label="On this page" className="px-1.5 pb-2">
                {contents}
              </nav>
            </details>
            {notice ? (
              <div role="note" className="mb-9 rounded-2xl bg-hover px-5 py-4 text-[15.5px] leading-[1.55] text-muted">
                {notice}
              </div>
            ) : null}

            {sections.map((section) => (
              <section key={section.id} id={section.id} aria-labelledby={`${section.id}-title`}>
                <h2 id={`${section.id}-title`} className="app-h2 text-ink">
                  {section.title}
                </h2>
                <div className="lg-prose">{section.content}</div>
              </section>
            ))}
          </article>
        </div>
      </div>
    </>
  );
}

/** A plain list with small round marks. */
export function Bullets({ items }: { items: ReactNode[] }) {
  return (
    <ul>
      {items.map((item, index) => (
        <li key={index}>{item}</li>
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
    <dl className="lg-rows">
      {shown.map((row) => (
        <div key={row.label}>
          <dt>{row.label}</dt>
          <dd className="fb-num">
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
      <p className="text-[15px] text-muted">{PRICE_NOTES.join(" ")}</p>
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
      <table className="lg-table max-sm:hidden">
        <thead>
          <tr>
            {head.map((cell) => (
              <th key={cell} scope="col">
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {row.map((cell, at) => (
                <td key={at}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="lg-stack sm:hidden">
        {rows.map((row, index) => (
          <div key={index}>
            <p className="font-medium text-ink">{row[0]}</p>
            <dl className="mt-1.5 space-y-1.5">
              {row.slice(1).map((cell, at) => (
                <div key={at}>
                  <dt className="text-[14.5px] text-muted">{head[at + 1]}</dt>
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
