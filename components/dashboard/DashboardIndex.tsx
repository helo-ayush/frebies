"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ToolCards } from "@/components/dashboard/ToolCards";
import { Search, X } from "lucide-react";
import { recentTools } from "@/components/dashboard/recent";
import { getCategory, tools, toolsForCategory, type CategorySlug, type Tool } from "@/lib/registry/tools";
import { searchTools } from "@/lib/search/tools";
import { useRouter } from "next/navigation";

type Filter = "all" | "free" | "ai";

const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "free", label: "Free" },
  { value: "ai", label: "AI" },
];

const matches = (tool: Tool, filter: Filter) =>
  filter === "all" || (filter === "free" ? tool.tier === "free" : tool.tier === "credits");

/** Three shelves of six: video has one tool, so it stands with audio. */
const SHELVES: CategorySlug[][] = [["image"], ["document"], ["audio", "video"]];

const HEADING = "mb-3 text-[16px] font-semibold";

/** Every tool on one page: type the job, or pick a card. */
export function DashboardIndex() {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  // Read after mount: the list lives in this browser.
  const [recent, setRecent] = useState<Tool[]>([]);
  useEffect(() => setRecent(recentTools()), []);
  const text = query.trim();
  const found = useMemo(() => (text ? searchTools(text, tools.length).filter((tool) => matches(tool, filter)) : []), [text, filter]);

  return (
    <div className="mx-auto max-w-[1180px] px-[var(--fb-pad)] pb-16 pt-[clamp(24px,5vh,56px)]">
      <h1 className="text-[clamp(25px,2.7vw,32px)] font-semibold !tracking-[-0.03em]">What do you need to do?</h1>
      <p className="mt-1.5 text-[15px] text-muted">{tools.length} tools for images, documents, audio and video.</p>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <form
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            if (found[0]) router.push(found[0].path);
          }}
          className="flex h-12 min-w-0 flex-1 basis-[280px] items-center gap-2.5 rounded-xl border border-line-strong bg-panel pl-4 pr-1.5 shadow-[var(--soft-shadow)] transition-shadow focus-within:border-ink focus-within:shadow-[0_0_0_3px_rgb(var(--c-ink)/0.1)]"
        >
          <Search size={19} strokeWidth={2} className="shrink-0 text-faint" aria-hidden />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setQuery("");
            }}
            aria-label="Search tools"
            placeholder="Compress a photo, merge PDFs…"
            className="h-full min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-faint focus-visible:outline-none"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear search"
              className="grid h-9 w-9 shrink-0 place-items-center rounded-md text-faint transition-colors hover:bg-hover hover:text-ink"
            >
              <X size={17} strokeWidth={2} aria-hidden />
            </button>
          ) : null}
        </form>

        <div role="radiogroup" aria-label="Show" className="flex rounded-xl bg-active p-1">
          {FILTERS.map((option) => {
            const on = filter === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => setFilter(option.value)}
                className={`h-10 rounded-lg px-4 text-[13.5px] font-semibold transition-colors ${
                  on ? "bg-key" : "text-muted hover:text-ink"
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>

      <div id="tools" className="mt-9 scroll-mt-[calc(var(--fb-bar)+16px)]">
        {text ? (
          <section aria-label="Search results" aria-live="polite">
            {found.length > 0 ? (
              <ToolCards tools={found} />
            ) : (
              <div className="rounded-xl border border-dashed border-line-strong px-6 py-14 text-center">
                <p className="text-[15px] font-medium">No tool for that yet</p>
                <p className="mt-1 text-[14px] text-muted">Try a format, a file type or the job itself.</p>
              </div>
            )}
          </section>
        ) : (
          <div className="space-y-10">
            {filter === "all" && recent.length > 0 ? (
              <section aria-labelledby="tools-recent">
                <h2 id="tools-recent" className={HEADING}>
                  Recent
                </h2>
                <ToolCards tools={recent} />
              </section>
            ) : null}
            {SHELVES.map((slugs) => {
              const list = slugs.flatMap((slug) => toolsForCategory(slug)).filter((tool) => matches(tool, filter));
              if (list.length === 0) return null;
              return (
                <section key={slugs.join()} aria-labelledby={`tools-${slugs[0]}`}>
                  <h2 id={`tools-${slugs[0]}`} className={HEADING}>
                    {slugs.map((slug, index) => (
                      <span key={slug}>
                        {index > 0 ? " and " : null}
                        <Link href={`/${slug}`} className="hover:underline hover:underline-offset-4">
                          {index > 0 ? getCategory(slug)?.name.toLowerCase() : getCategory(slug)?.name}
                        </Link>
                      </span>
                    ))}
                  </h2>
                  <ToolCards tools={list} />
                </section>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
