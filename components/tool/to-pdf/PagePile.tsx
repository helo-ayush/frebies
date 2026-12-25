"use client";

import { useEffect, useState, type CSSProperties } from "react";
import type { StudioImage } from "@/components/tool/studio/types";
import { stripSource } from "@/components/tool/studio/useImageQueue";
import { Roll } from "@/components/ui/Roll";
import type { PdfSettings } from "./model";
import { PageSheet, sheetAspect } from "./PageSheet";

/** More sheets than this only make the pile thicker, not clearer. */
const MOST = 9;

/**
 * The PDF being put together: each page slides under the pile when it is really done, and when the file is there a clip
 * bites it shut. Hovered, the finished pile fans out around its clip.
 */
export function PagePile({
  items,
  turns,
  settings,
  total,
  made,
  name,
  onOpen,
}: {
  /** The pages of the PDF, first page first. */
  items: readonly StudioImage[];
  turns: Record<string, number>;
  settings: PdfSettings;
  total: number;
  /** Pages finished so far; null once the file is made. */
  made: number | null;
  name: string;
  /** Opens the pages one by one. */
  onOpen: () => void;
}) {
  const done = made === null;
  // The first frame shows an empty table, so the first page can be seen coming in.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => setReady(true)));
    return () => cancelAnimationFrame(frame);
  }, []);

  const shown = items.slice(0, MOST).map((item) => {
    const aspect = sheetAspect(item, turns[item.id] ?? 0, settings);
    return { item, w: aspect >= 1 ? 1 : aspect, h: aspect >= 1 ? 1 / aspect : 1 };
  });
  const wide = Math.max(...shown.map((page) => page.w), 0.4);
  const high = Math.max(...shown.map((page) => page.h), 0.4);
  const lies = (index: number) => ready && (done || made >= Math.ceil(((index + 1) / shown.length) * total));

  const pile = (
    <>
      {shown.map(({ item, w, h }, index) => (
        <span
          key={item.id}
          data-in={lies(index) || undefined}
          className="tp-leaf"
          style={{ "--i": index, "--r": `${[-1.4, 1.9, -0.7, 2.6, -2.3, 1.1, -1.8, 2.2, 0.4][index]}deg`, width: `calc(var(--tp-u) * ${w})`, height: `calc(var(--tp-u) * ${h})`, zIndex: MOST - index } as CSSProperties}
        >
          <PageSheet src={stripSource(item) ?? item.preview} turn={turns[item.id] ?? 0} settings={settings} number={`${index + 1} / ${total}`} />
        </span>
      ))}
      <Clip />
    </>
  );
  const size = { width: `calc(var(--tp-u) * ${wide})`, height: `calc(var(--tp-u) * ${high})` };

  return (
    <div className="tp-scene" data-done={done || undefined}>
      {done ? (
        <button type="button" onClick={onOpen} aria-label={`Look through the pages of ${name}`} className="tp-pile" style={size}>
          {pile}
        </button>
      ) : (
        <div className="tp-pile" style={size}>{pile}</div>
      )}
      <div className="tp-caption" role="status">
        {done ? (
          <p key="name" className="app-h2 fb-unfold max-w-full truncate px-6">{name}</p>
        ) : (
          <>
            <p className="app-big">
              <Roll value={made} text={`${Math.round((made / Math.max(1, total)) * 100)}%`} />
            </p>
            <p className="tp-quiet mt-1">
              Page {Math.min(made + 1, total)} of {total}
            </p>
          </>
        )}
      </div>
    </div>
  );
}

/** A fat clay clip, like the one on the tool's own object. */
function Clip() {
  return (
    <span aria-hidden className="tp-clip">
      <svg viewBox="0 0 96 104" fill="none">
        <defs>
          <linearGradient id="tp-clip-a" x1="20" y1="44" x2="60" y2="104" gradientUnits="userSpaceOnUse">
            <stop stopColor="#2f8a71" />
            <stop offset="0.45" stopColor="#17604d" />
            <stop offset="1" stopColor="#0c3f32" />
          </linearGradient>
          <linearGradient id="tp-clip-b" x1="30" y1="4" x2="62" y2="60" gradientUnits="userSpaceOnUse">
            <stop stopColor="#fff9ee" />
            <stop offset="1" stopColor="#e9d3b1" />
          </linearGradient>
        </defs>
        <path d="M37 56 31 24c-1.7-10 5-17 17-17s18.7 7 17 17l-6 32" stroke="url(#tp-clip-b)" strokeWidth="9.5" strokeLinecap="round" />
        <path d="M27 47h42c4 0 6.6 2.2 7.8 5.8l12.3 37c1.8 5.4-1.3 9.2-6.7 9.2H13.6c-5.4 0-8.5-3.8-6.7-9.2l12.3-37C20.4 49.2 23 47 27 47Z" fill="url(#tp-clip-a)" />
        <path d="M28.5 53.5h38" stroke="#fff" strokeOpacity="0.32" strokeWidth="3.5" strokeLinecap="round" />
      </svg>
    </span>
  );
}
