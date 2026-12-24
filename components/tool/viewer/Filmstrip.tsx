"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check, Image as ImageIcon, ImageOff, Plus, X } from "lucide-react";

export type FilmItem = {
  id: string;
  name: string;
  src?: string | null;
  /** Corner note: a format or a saving. */
  badge?: ReactNode;
  /** This one has a finished result. */
  done?: boolean;
  /** Drawn while there is no picture yet. */
  placeholder?: ReactNode;
  title?: string;
  /** Show the whole picture, for pages: cropping one to a strip leaves only a few lines. */
  whole?: boolean;
};

/** A tray of frames under the viewer: pick, remove and add files in a batch. */
export function Filmstrip({
  items,
  activeId,
  onSelect,
  onRemove,
  onAdd,
  label = "Files in this batch",
  addLabel = "Add more files",
  className = "",
}: {
  items: readonly FilmItem[];
  activeId?: string | null;
  onSelect: (id: string) => void;
  onRemove?: (id: string) => void;
  onAdd?: () => void;
  label?: string;
  addLabel?: string;
  className?: string;
}) {
  const listRef = useRef<HTMLUListElement | null>(null);

  // Keep the chosen frame in sight without moving the page.
  useEffect(() => {
    const list = listRef.current;
    const node = list?.querySelector<HTMLElement>('[data-active="true"]');
    if (!list || !node) return;
    const start = node.offsetLeft - 16;
    const end = node.offsetLeft + node.offsetWidth + 16;
    if (start < list.scrollLeft) list.scrollTo({ left: start, behavior: "smooth" });
    else if (end > list.scrollLeft + list.clientWidth) {
      list.scrollTo({ left: end - list.clientWidth, behavior: "smooth" });
    }
  }, [activeId]);

  function onKeyDown(event: KeyboardEvent<HTMLUListElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const at = items.findIndex((item) => item.id === activeId);
    const next = items[at + (event.key === "ArrowRight" ? 1 : -1)];
    if (!next) return;
    event.preventDefault();
    onSelect(next.id);
    listRef.current
      ?.querySelector<HTMLButtonElement>(`[data-frame="${CSS.escape(next.id)}"] [data-slot="queue-item"]`)
      ?.focus({ preventScroll: true });
  }

  return (
    <div className={`app-desk-edge flex shrink-0 justify-center px-3 pb-3 sm:px-4 sm:pb-4 ${className}`}>
      <div className="flex min-w-0 max-w-full items-stretch overflow-hidden rounded-xl border border-line bg-panel">
        <ul
          ref={listRef}
          aria-label={label}
          onKeyDown={onKeyDown}
          className="relative flex min-w-0 gap-2.5 overflow-x-auto p-2.5 pb-2 [scrollbar-width:thin]"
        >
          {items.map((item) => {
            const active = item.id === activeId;
            return (
              <li key={item.id} data-frame={item.id} data-active={active} className="group relative w-[80px] shrink-0">
                <button
                  type="button"
                  onClick={() => onSelect(item.id)}
                  data-slot="queue-item"
                  aria-current={active ? "true" : undefined}
                  aria-label={`Show ${item.name}`}
                  title={item.title ?? item.name}
                  className="block w-full focus-visible:outline-none"
                >
                  <span
                    className={`${item.whole ? "bg-active" : "fb-checker"} relative block h-[52px] w-full overflow-hidden rounded-md ring-offset-panel transition-shadow group-has-[:focus-visible]:ring-2 group-has-[:focus-visible]:ring-ink group-has-[:focus-visible]:ring-offset-2 ${
                      active
                        ? "shadow-[0_0_0_2px_rgb(var(--c-panel)),0_0_0_4px_rgb(var(--c-ink))]"
                        : "shadow-[0_0_0_1px_rgb(var(--c-line-strong))] group-hover:shadow-[0_0_0_1px_rgb(var(--c-faint))]"
                    }`}
                  >
                    <FrameImage key={item.src} src={item.src} placeholder={item.placeholder} whole={item.whole} />
                  </span>
                  <span
                    className={`fb-num mt-1.5 flex h-4 items-center gap-1 px-0.5 text-[12px] leading-none ${
                      active ? "font-medium text-ink" : "text-faint"
                    }`}
                  >
                    <span className="truncate">{item.badge}</span>
                    {item.done ? <Check size={12} strokeWidth={2.6} className="ml-auto shrink-0 text-success" aria-label="Done" /> : null}
                  </span>
                </button>
                {onRemove ? (
                  <button
                    type="button"
                    onClick={() => onRemove(item.id)}
                    aria-label={`Remove ${item.name}`}
                    data-slot="queue-remove"
                    className="absolute right-1 top-1 grid h-[22px] w-[22px] place-items-center rounded-full bg-black/65 text-white opacity-0 transition after:absolute after:-inset-[9px] after:content-[''] hover:bg-black/85 focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
                  >
                    <X size={12} aria-hidden />
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
        {onAdd ? (
          <div className="flex shrink-0 border-l border-line p-1.5">
            <button
              type="button"
              onClick={onAdd}
              aria-label={addLabel}
              title={addLabel}
              className="grid w-[52px] place-items-center rounded-lg text-muted transition-colors hover:bg-hover hover:text-ink active:bg-active"
            >
              <Plus size={18} strokeWidth={1.9} aria-hidden />
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** The loaded picture as a small tile, for the start of a file row. */
export function FileThumb({ src }: { src?: string | null }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || failed === src) return <ImageIcon size={17} strokeWidth={1.9} aria-hidden />;
  return (
    <span className="fb-checker relative block h-9 w-9 overflow-hidden rounded-md !bg-[length:9px_9px]">
      <img src={src} alt="" draggable={false} onError={() => setFailed(src)} className="h-full w-full object-cover" />
      <span aria-hidden className="absolute inset-0 rounded-[inherit] shadow-[inset_0_0_0_1px_rgb(var(--c-ink)/0.12)]" />
    </span>
  );
}

function FrameImage({ src, placeholder, whole }: { src?: string | null; placeholder?: ReactNode; whole?: boolean }) {
  const [failed, setFailed] = useState(false);
  if (src && !failed) {
    return (
      <img
        src={src}
        alt=""
        draggable={false}
        onError={() => setFailed(true)}
        className={`h-full w-full ${whole ? "object-contain py-1" : "object-cover"}`}
      />
    );
  }
  return (
    <span className="grid h-full w-full place-items-center bg-hover text-faint">
      {failed ? <ImageOff size={17} aria-hidden /> : placeholder}
    </span>
  );
}
