"use client";

import Link from "next/link";
import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { MONTHLY_PLANS, TOPUP_PACKS, formatInr } from "@/lib/billing/catalog";
import { dubCost } from "@/lib/billing/prices";
import { creditLabel, tools } from "@/lib/registry/tools";
import { FREE_OFFER } from "@/lib/site/offer";
import { Arrow, EASE, MaskLines, Rule, Sq, useMedia } from "@/components/site/kit";

const free = tools.filter((tool) => tool.tier === "free");
const credits = tools.filter((tool) => tool.tier === "credits");

type Row = { key: string; label: string; value: string; href: string };

type Plan = {
  key: string;
  name: string;
  lines: string[];
  phoneLines: string[];
  list: Row[];
  /** A line under the list, followed by a link to the pricing page. */
  note?: string;
  stats: { value: string; label: string[] }[];
  cta: { label: string; href: string };
};

const toolRow = (tool: (typeof tools)[number]): Row => ({
  key: tool.path,
  label: tool.name,
  value: creditLabel(tool, true),
  href: tool.path,
});

const dubMinute = dubCost({ durationSec: 60, languages: 1 });

/** Passes first, then top-ups, from lib/billing/catalog.ts. */
const packs: Row[] = [
  ...MONTHLY_PLANS.map((plan) => ({
    key: plan.id,
    label: `${plan.name} pass · ${plan.credits.toLocaleString("en-IN")} credits, ${plan.days} days`,
    value: formatInr(plan.pricePaise),
    href: "/pricing#passes",
  })),
  ...TOPUP_PACKS.map((pack) => ({
    key: pack.id,
    label: `${pack.credits.toLocaleString("en-IN")} credits · never expire`,
    value: formatInr(pack.pricePaise),
    href: "/pricing#top-ups",
  })),
];
const cheapestPass = Math.min(...MONTHLY_PLANS.map((plan) => plan.pricePaise));

const PLANS: Plan[] = [
  {
    key: "free",
    name: "Free tools",
    lines: ["The everyday tools", "cost nothing, and they", "don't ask who you are."],
    phoneLines: ["The everyday", "tools cost", "nothing, and they", "don't ask", "who you are."],
    list: free.map(toolRow),
    stats: [
      { value: String(free.length), label: ["Tools, free", "for good"] },
      { value: "0", label: ["Accounts", "needed"] },
    ],
    cta: { label: "Start free", href: "/dashboard" },
  },
  {
    key: "credits",
    name: "AI credits",
    lines: ["AI tools run on credits.", "The price is on the button", "before you press it."],
    phoneLines: ["AI tools run", "on credits. The", "price is on the", "button before", "you press it."],
    list: credits.map(toolRow),
    note: `A dub costs ${dubMinute} ${dubMinute === 1 ? "credit" : "credits"} a minute for each language.`,
    stats: [
      { value: FREE_OFFER.stat.value, label: FREE_OFFER.stat.label },
      { value: "0", label: ["Charged if", "a run fails"] },
    ],
    cta: { label: FREE_OFFER.button, href: "/sign-up" },
  },
  {
    key: "packs",
    name: "Passes & top-ups",
    lines: ["Need more? A 30-day", "pass, paid once, or", "top-ups that never expire."],
    phoneLines: ["Need more?", "A 30-day pass,", "paid once, or", "top-ups that", "never expire."],
    list: packs,
    stats: [
      { value: formatInr(cheapestPass), label: ["Passes from,", "paid once"] },
      { value: "0", label: ["Autopay or", "renewals"] },
    ],
    cta: { label: "See pricing", href: "/pricing" },
  },
];

export function Pricing() {
  const [index, setIndex] = useState(0);
  const plan = PLANS[index];
  const phone = useMedia("(max-width: 639px)");
  const step = (by: number) => setIndex((value) => (value + by + PLANS.length) % PLANS.length);

  return (
    <section id="pricing" aria-label="Pricing" className="relative scroll-mt-[var(--fb-nav)] pt-[clamp(72px,8vw,130px)]">
      <div className="relative mx-[var(--fb-pad)] border-t border-[var(--fb-line)]">
        <Rule vertical className="bottom-0 left-0 top-0 hidden md:left-[18%] md:block" />
        <div className="grid md:grid-cols-[18%_minmax(0,1fr)]">
          <div className="flex items-center justify-between gap-6 py-7 md:flex-col md:items-start md:py-9">
            <p className="fb-label flex items-center gap-3">
              <Sq />
              Pricing //
            </p>
            <p className="fb-wide text-[24px]">
              0{index + 1}
              <span className="ml-1.5 text-[13px] text-[var(--fb-muted)]">/ 0{PLANS.length}</span>
            </p>
          </div>

          <div className="pb-12 md:pl-9 md:pt-9">
            {/* Every plan is named, so the arrows are never the only way to reach one */}
            <div role="tablist" aria-label="Plans" className="flex flex-wrap gap-x-7 gap-y-2">
              {PLANS.map((item, at) => (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={at === index}
                  onClick={() => setIndex(at)}
                  className={`relative pb-2.5 text-[15px] uppercase transition-colors ${
                    at === index ? "" : "text-[var(--fb-muted)] hover:text-[var(--fb-ink)]"
                  }`}
                >
                  {item.name}
                  {at === index && (
                    <motion.span
                      layoutId="fb-plan"
                      className="absolute inset-x-0 bottom-0 h-[2px] bg-[var(--fb-coral)]"
                      transition={{ duration: 0.45, ease: EASE }}
                    />
                  )}
                </button>
              ))}
            </div>

            <AnimatePresence mode="wait">
              <motion.div key={plan.key} exit={{ opacity: 0, transition: { duration: 0.15 } }} className="mt-9 md:min-h-[420px] lg:min-h-[390px]">
                <MaskLines
                  key={phone ? "phone" : "wide"}
                  as="h2"
                  className="fb-wide text-[clamp(25px,3.5vw,58px)] !leading-[1.04]"
                  lines={phone ? plan.phoneLines : plan.lines}
                />
                <ul className="mt-10 grid max-w-[1080px] gap-x-10 sm:grid-cols-2 xl:grid-cols-3">
                  {plan.list.map((row, at) => (
                    <motion.li
                      key={row.key}
                      initial={{ opacity: 0, y: 10 }}
                      whileInView={{ opacity: 1, y: 0 }}
                      viewport={{ once: true }}
                      transition={{ duration: 0.4, delay: 0.2 + at * 0.03, ease: EASE }}
                      className="border-t border-[var(--fb-line)]"
                    >
                      <Link
                        href={row.href}
                        className="flex items-baseline justify-between gap-4 py-3 text-[16px] transition-[padding,color] duration-300 hover:pl-2 hover:text-[var(--fb-coral)]"
                      >
                        {row.label}
                        <span className="fb-label shrink-0 !text-[12px]">{row.value}</span>
                      </Link>
                    </motion.li>
                  ))}
                </ul>
                {plan.note ? (
                  <p className="mt-5 max-w-[1080px] text-[14px] leading-[1.5] text-[var(--fb-muted)]">
                    {plan.note}{" "}
                    <Link
                      href="/pricing"
                      className="text-[var(--fb-ink)] underline decoration-[color:var(--fb-line-strong)] underline-offset-[3px] hover:text-[var(--fb-coral-deep)]"
                    >
                      See every price
                    </Link>
                  </p>
                ) : null}
              </motion.div>
            </AnimatePresence>
          </div>
        </div>

        <div className="grid border-t border-[var(--fb-line)] md:grid-cols-[18%_minmax(0,1fr)_auto]">
          <div className="grid grid-cols-2 max-md:order-last max-md:h-[64px]">
            {[-1, 1].map((by) => (
              <button
                key={by}
                type="button"
                onClick={() => step(by)}
                aria-label={by < 0 ? "Previous plan" : "Next plan"}
                className="grid place-items-center border-r border-[var(--fb-line)] transition-colors hover:bg-[var(--fb-coral)] hover:text-white max-md:border-b"
              >
                <span className={by < 0 ? "rotate-180" : ""}>
                  <Arrow />
                </span>
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-x-14 gap-y-5 bg-[var(--fb-panel)] px-6 py-8 md:px-9">
            {plan.stats.map((stat) => (
              <div key={`${plan.key}-${stat.label[0]}`} className="flex items-center gap-4">
                <MaskLines immediate className="fb-wide text-[clamp(40px,3.6vw,58px)]" lines={[stat.value]} />
                <p className="fb-label">
                  {stat.label[0]}
                  <br />
                  {stat.label[1]}
                </p>
              </div>
            ))}
          </div>
          <Link
            href={plan.cta.href}
            className="fb-btn fb-ear !h-auto min-h-[84px] !px-[clamp(32px,5vw,84px)]"
            style={{ ["--ear" as string]: "22px" }}
          >
            {plan.cta.label}
            <Arrow />
          </Link>
        </div>
      </div>
    </section>
  );
}
