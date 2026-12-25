"use client";

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { Image as ImageIcon, ImageOff, Plus, X } from "lucide-react";
import "./viewer.css";

export type FilmItem = {
  id: string;
  name: string;
  src?: string | null;
  /** Under the print: a format or a saving. */
  badge?: ReactNode;
  /** This one has a finished result. */
  done?: boolean;
  /** Drawn while there is no picture yet. */
  placeholder?: ReactNode;
  title?: string;
  /** Turned or mirrored, where `src` is the untouched picture. */
  turn?: { rotation?: number; flipX?: boolean; flipY?: boolean };
  /** Show the whole picture, for pages: cropping one to a strip leaves only a few lines. */
  whole?: boolean;
};

/** How a hand would lay them down: each one a little off straight, the same way every time. */
export function leanOf(index: number) {
  return ((((index * 47) % 11) - 5) / 5) * 1.9;
}

/** The files of a batch as small prints lying under the viewer: pick, remove and add. */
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
    <div className={`vw-strip ${className}`}>
      <ul ref={listRef} aria-label={label} onKeyDown={onKeyDown} className="relative">
        {items.map((item, index) => {
          const active = item.id === activeId;
          return (
            <li
              key={item.id}
              data-frame={item.id}
              data-active={active}
              data-done={item.done || undefined}
              className="vw-frame"
              style={{ "--lean": `${leanOf(index)}deg` } as CSSProperties}
            >
              <button
                type="button"
                onClick={() => onSelect(item.id)}
                data-slot="queue-item"
                aria-current={active ? "true" : undefined}
                aria-label={`Show ${item.name}${item.done ? ", done" : ""}`}
                title={item.title ?? item.name}
              >
                <span className={`vw-photo ${item.whole ? "is-page" : "fb-checker"}`}>
                  <FrameImage key={item.src} src={item.src} placeholder={item.placeholder} whole={item.whole} turn={item.turn} />
                </span>
                <span className="vw-badge">
                  <span className="truncate">{item.badge}</span>
                </span>
              </button>
              {onRemove ? (
                <button type="button" onClick={() => onRemove(item.id)} aria-label={`Remove ${item.name}`} data-slot="queue-remove" className="vw-off">
                  <X size={13} strokeWidth={2.2} aria-hidden />
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {onAdd ? (
        <button type="button" onClick={onAdd} aria-label={addLabel} title={addLabel} className="vw-plus">
          <Plus size={22} strokeWidth={1.8} aria-hidden />
        </button>
      ) : null}
    </div>
  );
}

/** The loaded picture as a small round tile, for the pill that names the file. */
export function FileThumb({ src }: { src?: string | null }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || failed === src) return <ImageIcon size={18} strokeWidth={1.8} aria-hidden />;
  return (
    <span className="fb-checker relative block h-9 w-9 overflow-hidden rounded-full !bg-[length:9px_9px]">
      <img src={src} alt="" draggable={false} onError={() => setFailed(src)} className="h-full w-full object-cover" />
      <span aria-hidden className="absolute inset-0 rounded-[inherit] shadow-[inset_0_0_0_1px_rgb(var(--c-ink)/0.1)]" />
    </span>
  );
}

function FrameImage({ src, placeholder, whole, turn }: { src?: string | null; placeholder?: ReactNode; whole?: boolean; turn?: FilmItem["turn"] }) {
  const [failed, setFailed] = useState(false);
  if (src && !failed) {
    return (
      <img
        src={src}
        alt=""
        draggable={false}
        onError={() => setFailed(true)}
        className={`h-full w-full ${whole ? "object-contain" : "object-cover"}`}
        style={
          turn?.rotation || turn?.flipX || turn?.flipY
            ? {
                // On its side it is enlarged a little, to still fill the frame.
                transform: `rotate(${turn.rotation ?? 0}deg) scale(${turn.flipX ? -1 : 1}, ${turn.flipY ? -1 : 1})${(turn.rotation ?? 0) % 180 ? " scale(1.4)" : ""}`,
              }
            : undefined
        }
      />
    );
  }
  return (
    <span className="grid h-full w-full place-items-center bg-hover text-faint">
      {failed ? <ImageOff size={17} aria-hidden /> : placeholder}
    </span>
  );
}
