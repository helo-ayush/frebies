import { DAILY_FREE_CREDITS } from "@/lib/billing/catalog";
import { sttCost, upscaleCost } from "@/lib/billing/prices";
import { tools, type Faq } from "@/lib/registry/tools";
import { CREDITS_LIVE } from "@/lib/site/business";
import { FREE_OFFER } from "@/lib/site/offer";
import { DEFAULT_GENERATION_TTL_HOURS } from "@/lib/storage/retention";

const freeCount = tools.filter((tool) => tool.tier === "free").length;

/** What the daily credits buy, from the same price functions the media worker charges with. */
const quickUpscale = upscaleCost({ mode: "fast", outWidth: 2000, outHeight: 1500 });
const sttMinute = sttCost({ durationSec: 60 });
const coverage = `cover about ${Math.floor(DAILY_FREE_CREDITS / quickUpscale)} quick upscales or ${Math.floor(DAILY_FREE_CREDITS / sttMinute)} minutes of transcription, and the pricing page lists every price`;

/** The home page's "Before you ask" questions. Shown on the page and sent to Google as FAQ structured data. */
export const HOME_FAQ: Faq[] = [
  {
    q: "Is it really free?",
    a: `Yes. The ${freeCount} everyday tools, including image conversion and compression, resizing, PDF merge and split, and audio conversion and trimming, are free, with no account, no watermark and no daily limit. Only the AI tools use credits.`,
  },
  {
    q: "Do my files get uploaded?",
    a: `Not by the free tools. They run in your browser, so the file stays on your device. AI tools send the file for processing and keep the result for up to ${DEFAULT_GENERATION_TTL_HOURS} hours so you can download it, then delete it.`,
  },
  {
    q: "Do I need an account?",
    a: `Only for the AI tools. Everything else works as soon as the page loads. ${FREE_OFFER.sentence}`,
  },
  {
    q: "What does a credit buy?",
    a: CREDITS_LIVE
      ? `AI runs. Each run is priced by its size or length, and its price is on the run button before anything starts. For example, the ${DAILY_FREE_CREDITS} free daily credits ${coverage}. If a run fails, the credits come back automatically.`
      : `AI runs. Each run is priced by its size or length, and its price is on the run button before anything starts. For example, ${DAILY_FREE_CREDITS} credits ${coverage}. Credits are not switched on yet, so runs cost nothing for now. Once they are, a run that fails gives its credits back automatically.`,
  },
  {
    q: "Will it work on my phone?",
    a: "Yes, every tool is built for touch and small screens. Very large files can hit your phone's memory limit, because the work happens on the phone.",
  },
];
