/**
 * What the site promises a new account for the AI tools, in one place, so the sign-up page, the bars, the
 * landing page and the FAQs never make two different offers.
 *
 * Follows CREDITS_LIVE in lib/site/business.ts: while credits are off, the AI tools are free for signed-in
 * accounts within daily limits; once they are on, every eligible account gets DAILY_FREE_CREDITS a day.
 */
import { DAILY_FREE_CREDITS } from "@/lib/billing/catalog";
import { CREDITS_LIVE } from "@/lib/site/business";

const N = DAILY_FREE_CREDITS;

export const FREE_OFFER = CREDITS_LIVE
  ? {
      /** A short button label. */
      button: `${N} credits a day`,
      /** The offer as two short lines (cards). */
      lines: [`${N} free credits`, "every day"] as [string, string],
      /** Two very short lines for the big type on the sign-up page. */
      headline: [`${N} credits`, "a day, free."] as [string, string],
      /** Two words for the sign-up machine's display. */
      display: ["DAILY", String(N)] as [string, string],
      /** One full sentence. */
      sentence: `Every eligible account gets ${N} free credits a day for the AI tools.`,
      /** The line under "Create an account". */
      signup: `${N} free credits a day for the AI tools, and a library of what you make.`,
      /** A big number and its two-line label, for the landing page's pricing panel. */
      stat: { value: String(N), label: ["Free credits", "every day"] as [string, string] },
    }
  : {
      button: "Sign up free",
      lines: ["AI tools, free", "while we set up credits"] as [string, string],
      headline: ["AI tools,", "on us."] as [string, string],
      display: ["AI", "FREE"] as [string, string],
      sentence: "The AI tools are free for signed-in accounts, within daily limits, while we set up credits.",
      signup: "The AI tools, free while we set up credits, and a library of what you make.",
      stat: { value: "Free", label: ["While we set", "up credits"] as [string, string] },
    };
