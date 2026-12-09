import { tools, type Faq } from "@/lib/registry/tools";

const freeCount = tools.filter((tool) => tool.tier === "free").length;

/** The home page's "Before you ask" questions. Shown on the page and sent to Google as FAQ structured data. */
export const HOME_FAQ: Faq[] = [
  {
    q: "Is it really free?",
    a: `Yes. The ${freeCount} everyday tools, including image conversion and compression, resizing, PDF merge and split, and audio conversion and trimming, are free, with no account, no watermark and no daily limit. Only the AI tools use credits.`,
  },
  {
    q: "Do my files get uploaded?",
    a: "Not by the free tools. They run in your browser, so the file stays on your device. AI tools send the file for processing and keep the result for 24 hours so you can download it, then delete it.",
  },
  {
    q: "Do I need an account?",
    a: "Only for the AI tools. Everything else works as soon as the page loads. Signing up gives you 25 credits.",
  },
  {
    q: "What does a credit buy?",
    a: "Each AI tool shows its cost on the run button before anything starts. If a run fails, the credits come back automatically.",
  },
  {
    q: "Will it work on my phone?",
    a: "Yes, every tool is built for touch and small screens. Very large files can hit your phone's memory limit, because the work happens on the phone.",
  },
];
