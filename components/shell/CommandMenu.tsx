"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { LayoutGrid, Search, X } from "lucide-react";
import { AppIconTile } from "@/components/icons/AppIcon";
import { seamLabel } from "@/components/ui/Seam";
import { categories, tools, type Tool } from "@/lib/registry/tools";
import { searchTools } from "@/lib/search/tools";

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
    const ranked = searchTools(text, 12).map((tool): Row => ({ kind: "tool", tool }));
    const pages = PAGES.filter((page) => page.kind === "page" && page.label.toLowerCase().includes(text));
    return [...ranked, ...pages];
  }, [query]);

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
      className="command-overlay mx-auto mb-auto mt-[min(12vh,110px)] w-[min(600px,calc(100vw-24px))] overflow-hidden rounded-2xl border-0 bg-raised p-0 text-ink shadow-pop"
    >
      <div className="flex h-[54px] items-center border-b border-line pl-4 pr-2">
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
          className="h-full w-full bg-transparent px-3 text-[16px] outline-none placeholder:text-faint focus-visible:outline-none"
        />
        <button
          type="button"
          onClick={onClose}
          aria-label="Close search"
          data-slot="dialog-close"
          className="grid h-9 w-9 shrink-0 place-items-center rounded-md text-faint transition-colors hover:bg-hover hover:text-ink"
        >
          <X size={17} strokeWidth={2} aria-hidden />
        </button>
      </div>

      <div ref={listRef} id={listId} role="listbox" aria-label="Results" className="studio-rail max-h-[min(58vh,460px)] overflow-y-auto p-1.5">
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
              className={`command-option flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left ${on ? "bg-active" : ""}`}
            >
              {row.kind === "tool" ? (
                <>
                  <AppIconTile path={row.tool.path} size={17} className="h-9 w-9 rounded-md" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[14px] font-semibold">{row.tool.name}</span>
                    <span className="block truncate text-[13px] text-muted">{row.tool.tagline}</span>
                  </span>
                  <span className={`shrink-0 text-[12.5px] ${on ? "text-muted" : "text-faint"}`}>
                    {row.tool.status === "soon" ? "Coming soon" : seamLabel(row.tool)}
                  </span>
                </>
              ) : (
                <>
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-hover text-muted">
                    <LayoutGrid size={17} strokeWidth={1.9} aria-hidden />
                  </span>
                  <span className="flex-1 text-[14px] font-medium">{row.label}</span>
                </>
              )}
            </button>
          );
        })}

        {rows.length === 0 ? (
          <div className="px-5 py-12 text-center">
            <p className="text-[15px] font-medium">No tool for that yet</p>
            <p className="mt-1 text-[14px] text-muted">Try a format, a file type or the job itself.</p>
          </div>
        ) : null}
      </div>
    </dialog>
  );
}
