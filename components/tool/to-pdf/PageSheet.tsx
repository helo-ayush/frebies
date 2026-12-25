"use client";

import { useState } from "react";
import type { StudioImage } from "@/components/tool/studio/types";
import { backgroundValue, marginMeta, pageAspect, type PdfSettings } from "./model";

/** The shape of an image's page, with its quarter turns counted in. */
export function sheetAspect(item: StudioImage, turn: number, settings: PdfSettings): number {
  const width = item.width || 800;
  const height = item.height || 600;
  const quarter = turn % 180 !== 0;
  return pageAspect({ settings, imageWidth: quarter ? height : width, imageHeight: quarter ? width : height });
}

/**
 * One page the way it will print: paper, margin, picture and number. It fills the box it is given, so the same page
 * lies on the table, stands large in the preview and sinks into the finished pile.
 */
export function PageSheet({
  src,
  alt = "",
  turn,
  settings,
  number,
  guide = false,
}: {
  src: string | null;
  alt?: string;
  /** Degrees clockwise. */
  turn: number;
  settings: PdfSettings;
  /** Printed at the foot when page numbers are on. */
  number: string;
  /** Show the margin for a moment (it was just changed). */
  guide?: boolean;
}) {
  const margin = settings.pageSize === "fit" ? 0 : marginMeta(settings.margin).percent;
  const quarter = turn % 180 !== 0;
  /** The source the browser could not draw. */
  const [broken, setBroken] = useState<string | null>(null);
  return (
    <span className="tp-paper" style={{ background: backgroundValue(settings.background) }}>
      <span className="tp-area" style={{ inset: `${margin}%` }}>
        {src && broken === src ? (
          <span className="tp-broken">This picture cannot be read.</span>
        ) : src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
            alt={alt}
            draggable={false}
            loading="lazy"
            decoding="async"
            onError={() => setBroken(src)}
            className={settings.fit === "cover" ? "object-cover" : "object-contain"}
            style={{
              // A quarter turn swaps the box, so the picture fills the page as it will in the PDF.
              width: quarter ? "100cqh" : "100%",
              height: quarter ? "100cqw" : "100%",
              transform: `translate(-50%, -50%) rotate(${turn % 360}deg)`,
              filter: settings.grayscale ? "grayscale(100%) contrast(108%)" : undefined,
            }}
          />
        ) : null}
        {guide && margin > 0 ? <span aria-hidden className="tp-guide" key={settings.margin} /> : null}
      </span>
      {settings.pageNumbers ? (
        <span
          aria-hidden
          className="tp-number"
          style={{
            color: settings.background === "black" ? "rgb(255 255 255 / 0.72)" : "#6d675c",
            textAlign: settings.pageNumberPosition === "bottom-right" ? "right" : settings.pageNumberPosition === "bottom-left" ? "left" : "center",
          }}
        >
          {number}
        </span>
      ) : null}
    </span>
  );
}
