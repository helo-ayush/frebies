"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { FeaturedTools, ToolCards } from "@/components/dashboard/ToolCards";
import { recentTools } from "@/components/dashboard/recent";
import { getCategory, tools, toolsForCategory, type CategorySlug, type Tool } from "@/lib/registry/tools";
import { searchTools } from "@/lib/search/tools";

type Tab = "all" | CategorySlug | "free";

const TABS: { value: Tab; label: string }[] = [
  { value: "all", label: "All" },
  { value: "image", label: "Images" },
  { value: "document", label: "Documents" },
  { value: "audio", label: "Audio" },
  { value: "video", label: "Video" },
  { value: "free", label: "Free" },
];

/** Jobs people come for most, one click away. */
const JOBS: { label: string; path: string }[] = [
  { label: "Photo under 100 KB", path: "/image/compress" },
  { label: "HEIC to JPG", path: "/image/convert" },
  { label: "Merge PDFs", path: "/document/merge-pdf" },
  { label: "Trim an MP3", path: "/audio/trim" },
];

const FEATURED = ["/document/edit-pdf", "/video/dubbing"];
const FEATURED_WORDS: Record<string, string> = {
  "/document/edit-pdf": "Click any text and type. Sign, draw, fill in forms and move pages.",
  "/video/dubbing": "Hear a video in another language, in the speaker's own voice.",
};

/** Three shelves: video has one tool, so it stands with audio. The two featured tools are not repeated. */
const SHELVES: CategorySlug[][] = [["image"], ["document"], ["audio", "video"]];
const HEADING = "mb-4 text-[18px] font-semibold !tracking-[-0.025em]";

const featured = FEATURED.map((path) => tools.find((tool) => tool.path === path)).filter((tool): tool is Tool => Boolean(tool));

/** The tabs, with one line that slides to the picked one. */
function Tabs({ value, onChange }: { value: Tab; onChange: (tab: Tab) => void }) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [line, setLine] = useState<{ left: number; width: number } | null>(null);

  const measure = () => {
    const key = rowRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (key) setLine({ left: key.offsetLeft, width: key.offsetWidth });
  };
  useLayoutEffect(measure, [value]);
  useEffect(() => {
    void document.fonts?.ready.then(measure);
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  return (
    <div
      ref={rowRef}
      role="tablist"
      aria-label="Kinds of tools"
      className="relative -mx-[var(--fb-pad)] mb-7 flex gap-7 overflow-x-auto border-b border-line px-[var(--fb-pad)] sm:mx-0 sm:px-0"
    >
      {TABS.map((option) => {
        const on = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onChange(option.value)}
            className={`h-11 shrink-0 text-[14.5px] font-medium transition-colors ${on ? "text-ink" : "text-faint hover:text-ink"}`}
          >
            {option.label}
          </button>
        );
      })}
      {line ? (
        <span
          aria-hidden
          className="absolute bottom-0 left-0 h-[2px] w-px origin-left bg-ink transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
          style={{ transform: `translateX(${line.left}px) scaleX(${line.width})` }}
        />
      ) : null}
    </div>
  );
}

/** Every tool on one page: type the job, pick a tab, or take a card. */
export function DashboardIndex() {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<Tab>("all");
  // Read after mount: the list lives in this browser.
  const [recent, setRecent] = useState<Tool[]>([]);
  useEffect(() => setRecent(recentTools()), []);

  const text = query.trim();
  const found = useMemo(() => (text ? searchTools(text, tools.length) : []), [text]);
  const picked = tab === "all" ? [] : tab === "free" ? tools.filter((tool) => tool.tier === "free") : toolsForCategory(tab);

  return (
    <div className="mx-auto max-w-[1180px] px-[var(--fb-pad)] pb-24 pt-[clamp(32px,8vh,84px)]">
      <header className="mx-auto max-w-[720px] text-center">
        <h1 className="text-[clamp(30px,4vw,48px)] font-semibold leading-[1.08] !tracking-[-0.038em]">What do you need to do?</h1>
        <form
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            if (found[0]) router.push(found[0].path);
          }}
          className="mt-7 flex h-[58px] items-center gap-3 rounded-2xl border border-line-strong bg-panel pl-5 pr-2 text-left shadow-[0_14px_36px_-22px_rgb(0_0_0/0.4)] transition-[border-color,box-shadow] duration-200 focus-within:border-ink focus-within:shadow-[0_0_0_4px_rgb(var(--c-ink)/0.08)]"
        >
          <Search size={20} strokeWidth={2} className="shrink-0 text-faint" aria-hidden />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setQuery("");
            }}
            aria-label="Search tools"
            placeholder="Search for a tool or a job"
            className="h-full min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-faint focus-visible:outline-none"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear search"
              className="grid h-10 w-10 shrink-0 place-items-center rounded-lg text-faint transition-colors hover:bg-hover hover:text-ink"
            >
              <X size={18} strokeWidth={2} aria-hidden />
            </button>
          ) : null}
        </form>
        <p className="mt-4 flex flex-wrap justify-center gap-x-5 gap-y-1 text-[14px]">
          <span className="py-1 text-faint">Popular</span>
          {JOBS.map((job) => (
            <Link key={job.path} href={job.path} className="app-underline py-1 font-medium text-muted transition-colors hover:text-ink">
              {job.label}
            </Link>
          ))}
        </p>
      </header>

      <div id="tools" className="mt-[clamp(36px,7vh,72px)] scroll-mt-[calc(var(--fb-bar)+16px)]">
        {text ? (
          <section aria-label="Search results" aria-live="polite">
            {found.length > 0 ? (
              <ToolCards tools={found} />
            ) : (
              <div className="rounded-2xl border border-dashed border-line-strong px-6 py-14 text-center">
                <p className="text-[15px] font-semibold">No tool for that yet</p>
                <p className="mt-1 text-[14px] text-muted">Try a format, a file type or the job itself.</p>
              </div>
            )}
          </section>
        ) : (
          <>
            <Tabs value={tab} onChange={setTab} />
            {tab === "all" ? (
              <div className="space-y-14">
                <div className="space-y-5">
                  {recent.length > 0 ? (
                    <p className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[14px]">
                      <span className="py-1 text-faint">Recent</span>
                      {recent.map((tool) => (
                        <Link key={tool.path} href={tool.path} className="app-underline py-1 font-medium text-muted transition-colors hover:text-ink">
                          {tool.name}
                        </Link>
                      ))}
                    </p>
                  ) : null}
                  <section aria-label="Biggest tools">
                    <FeaturedTools tools={featured} words={FEATURED_WORDS} />
                  </section>
                </div>
                {SHELVES.map((slugs) => (
                  <section key={slugs.join()} aria-labelledby={`tools-${slugs[0]}`}>
                    <h2 id={`tools-${slugs[0]}`} className={HEADING}>
                      {getCategory(slugs[0])?.name}
                    </h2>
                    <ToolCards tools={slugs.flatMap((slug) => toolsForCategory(slug)).filter((tool) => !FEATURED.includes(tool.path))} />
                  </section>
                ))}
              </div>
            ) : (
              <div key={tab} className="fb-unfold">
                <ToolCards tools={picked} />
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
