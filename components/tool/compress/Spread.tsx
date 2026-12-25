"use client";

import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { ImageOff, Plus, X } from "lucide-react";
import { DropOver } from "@/components/tool/viewer/DropOver";
import { leanOf } from "@/components/tool/viewer/Filmstrip";
import { BusyPill } from "@/components/tool/viewer/ImageViewer";
import "@/components/tool/viewer/viewer.css";
import "./tools.css";

export type Piece = {
  id: string;
  name: string;
  src?: string | null;
  /** Its shape, once known. */
  width?: number;
  height?: number;
  /** Big under the print: its size, its kind. */
  figure: ReactNode;
  /** Quiet, under that. */
  line?: ReactNode;
  state?: "busy" | "done" | "failed";
  /** Sheets lying under the print, 0 to 5: how heavy the file is. */
  sheets?: number;
  /** Only this part of the picture is on the print, as fractions of it. */
  crop?: { x: number; y: number; width: number; height: number } | null;
  /** How it is turned and mirrored, with the shape it then has: the picture in `src` is the untouched one. */
  turn?: { rotation: number; flipX: boolean; flipY: boolean; aspect: number };
  /** How the picture fills a print of another shape. */
  fit?: "cover" | "contain" | "fill";
  /** Painted behind it where it leaves room. */
  backdrop?: string;
  /** Stamped on the print: its new kind. */
  stamp?: string;
  title?: string;
};

/** Edges of the sheets under a print, from the top one down: the colours of the compressor's clay stack. */
const SHEETS = ["#f8e6cf", "#f2552c", "#f8b62d", "#f8e6cf", "#125544"];
/** The words under a print, and the sheets that can stick out above them. */
const CAPTION = 64;
const PILE = 22;

const plusSize = (print: number) => Math.max(72, print * 0.46);
/** Width of the white edge around a print, as in tools.css. */
const EDGE = 6;

/** How large the prints can be for all of them to lie on the table. */
function printSize(shapes: number[], w: number, h: number, phone: boolean, caption: number) {
  const gapX = phone ? 18 : 34;
  const gapY = phone ? 20 : 26;
  const least = phone ? 92 : 112;
  let best = 0;
  for (let size = phone ? 150 : 292; size > least; size -= 6) {
    let rows = 0;
    let x = Infinity;
    let row = 0;
    let used = 0;
    let alone = false;
    const plus = plusSize(size);
    // The last one is the key that adds more: it must not end up alone below the edge.
    for (const [width, height] of [...shapes.map((shape) => [Math.max(96, size * Math.sqrt(shape)), size / Math.sqrt(shape)]), [plus, plus]]) {
      if (x + width > w) {
        used += rows ? row + caption + gapY : 0;
        rows += 1;
        alone = width === plus && height === plus;
        x = 0;
        row = 0;
      }
      x += width + gapX;
      row = Math.max(row, height);
    }
    if (used + row + caption > h) continue;
    best ||= size;
    // A little smaller is better than a key alone on a row of its own.
    if (!alone) return size;
    if (size < best * 0.8) break;
  }
  return best || least;
}

/**
 * A batch laid out like prints on a table. Each keeps its shape and leans a little; it lifts under the cursor, is
 * worked on where it lies, and opens large with a click.
 */
export function Spread({
  label,
  pieces,
  running = false,
  progress,
  busyLabel,
  dragging = false,
  onOpen,
  onRemove,
  onAdd,
  children,
}: {
  label: string;
  pieces: readonly Piece[];
  running?: boolean;
  /** 0 to 1, the real progress of the run. */
  progress?: number;
  busyLabel?: string;
  dragging?: boolean;
  onOpen: (id: string) => void;
  onRemove: (id: string) => void;
  onAdd: () => void;
  /** Pills over the table. */
  children?: ReactNode;
}) {
  const port = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ w: 0, h: 0, phone: false });
  useLayoutEffect(() => {
    const node = port.current;
    if (!node) return;
    const measure = () => {
      const css = getComputedStyle(node);
      const phone = window.innerWidth < 1024;
      setRoom({
        w: node.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight),
        // The run's own pill comes and goes; the prints keep their size.
        h: phone ? Math.max(360, window.innerHeight * 0.58) : node.clientHeight - 76 - 26,
        phone,
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const shapes = pieces.map((piece) => (piece.width && piece.height ? Math.min(2.4, Math.max(0.5, piece.width / piece.height)) : 1.33));
  const key = shapes.map((shape) => shape.toFixed(2)).join();
  const piled = pieces.some((piece) => (piece.sheets ?? 0) > 1);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const size = useMemo(() => printSize(shapes, room.w, room.h, room.phone, CAPTION + (piled ? PILE : 0)), [key, room, piled]);

  function tilt(event: PointerEvent<HTMLLIElement>) {
    if (event.pointerType !== "mouse") return;
    const node = event.currentTarget;
    const rect = node.getBoundingClientRect();
    node.dataset.tilting = "";
    node.style.setProperty("--rx", String(((event.clientX - rect.left) / rect.width) * 2 - 1));
    node.style.setProperty("--ry", String(((event.clientY - rect.top) / rect.height) * 2 - 1));
  }
  function rest(event: PointerEvent<HTMLLIElement>) {
    const node = event.currentTarget;
    delete node.dataset.tilting;
    node.style.setProperty("--rx", "0");
    node.style.setProperty("--ry", "0");
  }

  return (
    <div className="ti-table" data-running={running || undefined}>
      <div ref={port} className="ti-spread">
        <ul aria-label={label}>
          {room.w > 0
            ? pieces.map((piece, index) => {
                const wide = size * Math.sqrt(shapes[index]);
                return (
                  <li
                    key={piece.id}
                    className="ti-piece"
                    data-state={piece.state}
                    onPointerMove={tilt}
                    onPointerLeave={rest}
                    style={{ width: Math.max(96, wide), "--at": index, "--pile": piled ? Math.min(5, piece.sheets ?? 0) : 0, "--lean": `${leanOf(index)}deg` } as CSSProperties}
                  >
                    <button type="button" data-slot="queue-item" onClick={() => onOpen(piece.id)} title={piece.title ?? piece.name} aria-label={`Open ${piece.title ?? piece.name}`}>
                      <span className="ti-sheet mx-auto" style={{ width: wide, height: size / Math.sqrt(shapes[index]) }}>
                        <span aria-hidden className="ti-shade" />
                        {piece.sheets === undefined
                          ? null
                          : SHEETS.map((color, at) => (
                              <span
                                key={at}
                                aria-hidden
                                className={`ti-under ${at < (piece.sheets ?? 0) ? "" : "is-gone"}`}
                                style={{ background: color, zIndex: 5 - at, "--n": at + 1 } as CSSProperties}
                              />
                            ))}
                        <span className="ti-print fb-checker">
                          <PrintImage key={piece.src} piece={piece} shape={(wide - EDGE * 2) / (size / Math.sqrt(shapes[index]) - EDGE * 2)} />
                        </span>
                        {piece.stamp ? (
                          <span key={piece.stamp} aria-hidden className="ti-stamp">
                            {piece.stamp}
                          </span>
                        ) : null}
                      </span>
                      <span className="ti-says">
                        <span>{piece.figure}</span>
                        <span>{piece.line}</span>
                      </span>
                    </button>
                    {running ? null : (
                      <button type="button" onClick={() => onRemove(piece.id)} aria-label={`Remove ${piece.name}`} data-slot="queue-remove" className="vw-off z-10">
                        <X size={13} strokeWidth={2.2} aria-hidden />
                      </button>
                    )}
                  </li>
                );
              })
            : null}
          {room.w > 0 && !running ? (
            <li className="contents">
              <button type="button" onClick={onAdd} aria-label="Add more images" title="Add more images" className="ti-more" style={{ width: plusSize(size), height: plusSize(size) }}>
                <Plus size={26} strokeWidth={1.6} aria-hidden />
              </button>
            </li>
          ) : null}
        </ul>
      </div>
      {children}
      {running ? <BusyPill label={busyLabel ?? "Working"} progress={progress} /> : null}
      {dragging ? <DropOver /> : null}
    </div>
  );
}

/** The picture on a print whose inside is `shape` wide for 1 high: cropped, turned and mirrored as the result will be. */
function PrintImage({ piece, shape }: { piece: Piece; shape: number }) {
  const { src, crop, turn, fit = "cover", backdrop } = piece;
  const [failed, setFailed] = useState(false);
  if (!src || failed) {
    return <span className="grid h-full w-full place-items-center bg-hover text-faint">{failed ? <ImageOff size={22} strokeWidth={1.6} aria-hidden /> : null}</span>;
  }
  const img = (style?: CSSProperties) => <img src={src} alt="" draggable={false} onError={() => setFailed(true)} style={style} />;
  if (!turn) return img();

  // The whole picture lies in a box as much larger than the print as the crop is smaller than it.
  let box: CSSProperties = { inset: 0, background: backdrop };
  let aspect = shape;
  if (crop) {
    aspect = turn.aspect;
    // A print is never drawn as long and thin as some crops are: then it shows the middle of one.
    const own = (crop.width * aspect) / crop.height;
    const width = own > shape ? (shape * crop.height) / aspect : crop.width;
    const height = own > shape ? crop.height : (crop.width * aspect) / shape;
    const x = crop.x + (crop.width - width) / 2;
    const y = crop.y + (crop.height - height) / 2;
    box = { width: `${100 / width}%`, height: `${100 / height}%`, left: `${(-x / width) * 100}%`, top: `${(-y / height) * 100}%` };
  }
  const onSide = turn.rotation % 180 !== 0;
  return (
    <span className="absolute" style={box}>
      {img({
        position: "absolute",
        left: "50%",
        top: "50%",
        maxWidth: "none",
        width: onSide ? `${100 / aspect}%` : "100%",
        height: onSide ? `${100 * aspect}%` : "100%",
        objectFit: crop ? "fill" : fit,
        transform: `translate(-50%, -50%) rotate(${turn.rotation}deg) scale(${turn.flipX ? -1 : 1}, ${turn.flipY ? -1 : 1})`,
      })}
    </span>
  );
}
