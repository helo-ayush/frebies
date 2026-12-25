"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { Clay } from "@/components/clay/Clay";
import { Desk } from "@/components/dashboard/Desk";
import { ToolCards } from "@/components/dashboard/ToolCards";
import { recentTools } from "@/components/dashboard/recent";
import { tools, toolsForCategory, type CategorySlug, type Tool } from "@/lib/registry/tools";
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

/** Three shelves of six: video has one tool, so it leads the audio tools. Each has one big card. */
const SHELVES: { slugs: CategorySlug[]; name: string; lead: string; flip?: boolean }[] = [
  { slugs: ["image"], name: "Images", lead: "/image/compress" },
  { slugs: ["document"], name: "Documents", lead: "/document/edit-pdf", flip: true },
  { slugs: ["audio", "video"], name: "Audio and video", lead: "/video/dubbing" },
];

/** The tabs, with a pill that slides to the picked one. */
function Tabs({ value, onChange }: { value: Tab; onChange: (tab: Tab) => void }) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [pill, setPill] = useState<{ left: number; width: number } | null>(null);

  const measure = () => {
    const key = rowRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (key) setPill({ left: key.offsetLeft, width: key.offsetWidth });
  };
  useLayoutEffect(measure, [value]);
  useEffect(() => {
    void document.fonts?.ready.then(measure);
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  return (
    <div className="-mx-[var(--fb-pad)] overflow-x-auto px-[var(--fb-pad)] [scrollbar-width:none] sm:mx-0 sm:px-0">
      <div ref={rowRef} role="tablist" aria-label="Kinds of tools" className="app-tabs">
        {pill ? <span aria-hidden className="app-tabs-pill" style={{ width: pill.width, transform: `translateX(${pill.left}px)` }} /> : null}
        {TABS.map((option) => (
          <button key={option.value} type="button" role="tab" aria-selected={value === option.value} onClick={() => onChange(option.value)}>
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Every tool on one page: drop a file, type the job, pick a tab, or take a card. */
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

  const search = (
    <form
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        if (found[0]) router.push(found[0].path);
      }}
      className="app-search"
    >
      <Search size={19} strokeWidth={1.9} className="shrink-0 text-faint" aria-hidden />
      <input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") setQuery("");
        }}
        aria-label="Search tools"
        placeholder="Search for a tool or a job"
      />
      {query ? (
        <button type="button" onClick={() => setQuery("")} aria-label="Clear search">
          <X size={18} strokeWidth={2} aria-hidden />
        </button>
      ) : null}
    </form>
  );

  return (
    <div className="mx-auto max-w-[1240px] px-[var(--fb-pad)] pb-24 pt-1 lg:pt-2">
      <Desk search={search} />

      <div id="tools" className="mt-[clamp(28px,5vh,44px)] scroll-mt-[calc(var(--fb-bar)+16px)]">
        {text ? (
          <section aria-label="Search results" aria-live="polite">
            {found.length > 0 ? (
              <ToolCards tools={found} />
            ) : (
              <div className="relative h-[320px] overflow-hidden rounded-2xl" data-room="plain" data-clay-area style={{ background: "var(--room)" }}>
                <Clay name="nothing" fit={{ base: 96 }} playable />
                <div className="absolute inset-x-6 bottom-6 text-center">
                  <p className="app-h3">No tool for that yet</p>
                  <p className="mt-1 text-[14.5px] text-muted">Try a format, a file type or the job itself.</p>
                </div>
              </div>
            )}
          </section>
        ) : (
          <>
            <div className="mb-8 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
              <Tabs value={tab} onChange={setTab} />
              {recent.length > 0 ? (
                <p className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[14.5px] max-sm:hidden">
                  <span className="text-faint">Recent</span>
                  {recent.slice(0, 3).map((tool) => (
                    <Link key={tool.path} href={tool.path} className="app-underline py-1 text-muted transition-colors hover:text-ink">
                      {tool.name}
                    </Link>
                  ))}
                </p>
              ) : null}
            </div>
            {tab === "all" ? (
              <div className="space-y-[clamp(40px,7vh,64px)]">
                {SHELVES.map(({ slugs, name, lead, flip }) => (
                  <section key={name} aria-labelledby={`tools-${slugs[0]}`}>
                    <h2 id={`tools-${slugs[0]}`} className="app-h2 mb-5">
                      {name}
                    </h2>
                    <ToolCards tools={slugs.flatMap((slug) => toolsForCategory(slug))} lead={lead} flip={flip} />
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
