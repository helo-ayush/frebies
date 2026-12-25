"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { LayoutGrid, Search, X } from "lucide-react";
import { Clay } from "@/components/clay/Clay";
import { roomOf } from "@/components/clay/rooms";
import { AppIcon } from "@/components/icons/AppIcon";
import { seamLabel } from "@/components/ui/Seam";
import { categories, tools, type Tool } from "@/lib/registry/tools";
import { findTools } from "@/components/dashboard/find";

type Row = { kind: "tool"; tool: Tool } | { kind: "page"; label: string; path: string };

const PAGES: Row[] = [
  { kind: "page", label: "All tools", path: "/dashboard" },
  ...categories.map((category): Row => ({ kind: "page", label: category.title, path: `/${category.slug}` })),
];

/** Ctrl K. Type the job, arrow to the tool, Enter to open it. */
export function CommandMenu({ open, onClose }: { open: boolean; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setQuery("");
      setActive(0);
      dialog.showModal();
      window.setTimeout(() => inputRef.current?.focus(), 0);
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const rows = useMemo<Row[]>(() => {
    const text = query.trim().toLowerCase();
    if (!text) return [...tools.map((tool): Row => ({ kind: "tool", tool })), ...PAGES];
    const ranked = findTools(text, 12).map((tool): Row => ({ kind: "tool", tool }));
    const pages = PAGES.filter((page) => page.kind === "page" && page.label.toLowerCase().includes(text));
    return [...ranked, ...pages];
  }, [query]);

  const picked = rows[active]?.kind === "tool" ? rows[active].tool : null;

  useEffect(() => setActive(0), [query]);

  useEffect(() => {
    listRef.current?.querySelector(`[data-row="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function go(row: Row | undefined) {
    if (!row) return;
    onClose();
    const path = row.kind === "tool" ? row.tool.path : row.path;
    // A tool with unsaved work may want to ask first.
    if (!window.dispatchEvent(new CustomEvent("frebies:leave", { cancelable: true, detail: path }))) return;
    router.push(path);
  }

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === dialogRef.current) onClose();
      }}
      aria-label="Search tools"
      className="command-overlay mx-auto mb-auto mt-[min(12vh,110px)] w-[min(820px,calc(100vw-24px))] overflow-hidden rounded-[26px] border-0 bg-raised p-0 text-ink shadow-pop"
    >
      <div className="flex h-[62px] items-center pl-6 pr-3">
        <Search size={18} strokeWidth={2} className="shrink-0 text-faint" aria-hidden />
        <input
          ref={inputRef}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setActive((value) => Math.min(rows.length - 1, value + 1));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setActive((value) => Math.max(0, value - 1));
            } else if (event.key === "Enter") {
              event.preventDefault();
              go(rows[active]);
            }
          }}
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={rows.length > 0 ? `${listId}-${active}` : undefined}
          aria-label="Search tools or pages"
          placeholder="Search for a tool or a job"
          className="h-full w-full bg-transparent px-3 text-[17px] outline-none placeholder:text-faint focus-visible:outline-none"
        />
        <button
          type="button"
          onClick={onClose}
          aria-label="Close search"
          data-slot="dialog-close"
          className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-faint transition-colors hover:bg-hover hover:text-ink"
        >
          <X size={17} strokeWidth={2} aria-hidden />
        </button>
      </div>

      <div className="flex h-[min(58vh,440px)] gap-2 p-2 pt-0">
      <div ref={listRef} id={listId} role="listbox" aria-label="Results" className="studio-rail min-w-0 flex-1 overflow-y-auto">
        {rows.map((row, index) => {
          const on = index === active;
          const key = row.kind === "tool" ? row.tool.path : `page-${row.path}`;
          return (
            <button
              key={key}
              id={`${listId}-${index}`}
              data-row={index}
              type="button"
              role="option"
              aria-selected={on}
              onPointerMove={() => setActive(index)}
              onClick={() => go(row)}
              className={`command-option flex w-full items-center gap-3 rounded-[18px] px-3 py-2.5 text-left ${on ? "bg-hover" : ""}`}
            >
              {row.kind === "tool" ? (
                <>
                  <AppIcon path={row.tool.path} size={19} className={`mx-2 shrink-0 ${on ? "" : "text-muted"}`} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-medium">{row.tool.name}</span>
                    <span className="block truncate text-[13px] text-muted">{row.tool.tagline}</span>
                  </span>
                  <span className={`shrink-0 text-[12.5px] ${on ? "text-muted" : "text-faint"}`}>
                    {row.tool.status === "soon" ? "Coming soon" : seamLabel(row.tool)}
                  </span>
                </>
              ) : (
                <>
                  <span className="grid h-9 w-9 shrink-0 place-items-center text-muted">
                    <LayoutGrid size={17} strokeWidth={1.9} aria-hidden />
                  </span>
                  <span className="flex-1 text-[14px] font-medium">{row.label}</span>
                </>
              )}
            </button>
          );
        })}

        {rows.length === 0 ? (
          <div className="flex flex-col justify-center px-5 py-12 text-center md:h-full">
            <p className="app-h3">No tool for that yet</p>
            <p className="mt-1 text-[14.5px] text-muted">Try a format, a file type or the job itself.</p>
          </div>
        ) : null}
      </div>
      {/* The picked tool, doing its job. */}
      {open ? (
        <div data-room={picked ? roomOf(picked.path) : "plain"} data-clay-area className="relative hidden w-[300px] shrink-0 overflow-hidden rounded-[20px] transition-colors duration-300 md:block" style={{ background: "var(--room)", color: "var(--on-room)" }}>
          <Clay key={picked?.path ?? "nothing"} name={picked?.path ?? (rows.length ? "catcher" : "nothing")} job={picked ? 1 : 0} fit={{ base: picked ? 96 : 24, top: 16 }} />
          {picked ? (
            <div className="absolute inset-x-5 bottom-5">
              <p className="text-[22px] leading-tight tracking-[-0.03em] [font-family:var(--font-host)] [font-weight:350]">{picked.name}</p>
              <p className="mt-1 text-[14px] text-[color:var(--on-room-2)]">{picked.status === "soon" ? "Coming soon" : seamLabel(picked)}</p>
            </div>
          ) : null}
        </div>
      ) : null}
      </div>
    </dialog>
  );
}
