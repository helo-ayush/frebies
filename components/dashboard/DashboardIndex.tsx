"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { ToolCards } from "@/components/dashboard/ToolCards";
import { CloseGlyph, SearchGlyph } from "@/components/icons/NavGlyph";
import { categories, tools, toolsForCategory, type Tool } from "@/lib/registry/tools";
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

/** Every tool on one page: type the job, or pick a card. */
export function DashboardIndex() {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const text = query.trim();
  const found = useMemo(() => (text ? searchTools(text, tools.length).filter((tool) => matches(tool, filter)) : []), [text, filter]);

  return (
    <div className="mx-auto max-w-[1180px] px-[var(--fb-pad)] pb-16 pt-[clamp(24px,5vh,56px)]">
      <h1 className="text-[clamp(24px,2.6vw,30px)] font-semibold tracking-[-0.02em]">What do you need to do?</h1>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <form
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            if (found[0]) router.push(found[0].path);
          }}
          className="flex h-12 min-w-0 flex-1 basis-[280px] items-center gap-2.5 rounded-xl border border-line-strong bg-raised pl-3.5 pr-1.5 transition-shadow focus-within:border-ink focus-within:shadow-[0_0_0_3px_rgb(var(--c-ink)/0.1)]"
        >
          <SearchGlyph size={19} className="shrink-0 text-faint" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setQuery("");
            }}
            aria-label="Search tools"
            placeholder="Compress to 100 KB, merge PDFs, trim an MP3"
            className="h-full min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-faint focus-visible:outline-none"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear search"
              className="grid h-9 w-9 shrink-0 place-items-center rounded-md text-faint transition-colors hover:bg-hover hover:text-ink"
            >
              <CloseGlyph size={16} />
            </button>
          ) : null}
        </form>

        <div role="radiogroup" aria-label="Show" className="flex rounded-lg bg-active p-1">
          {FILTERS.map((option) => {
            const on = filter === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => setFilter(option.value)}
                className={`h-9 rounded-md px-4 text-[14px] font-medium transition-colors ${
                  on ? "bg-raised shadow-[0_1px_2px_rgb(0_0_0/0.12)]" : "text-muted hover:text-ink"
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
          <div className="space-y-9">
            {categories.map((category) => {
              const list = toolsForCategory(category.slug).filter((tool) => matches(tool, filter));
              if (list.length === 0) return null;
              return (
                <section key={category.slug} aria-labelledby={`tools-${category.slug}`}>
                  <h2 id={`tools-${category.slug}`} className="mb-3 text-[15px] font-semibold">
                    <Link href={`/${category.slug}`} className="hover:underline hover:underline-offset-4">
                      {category.name}
                    </Link>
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
