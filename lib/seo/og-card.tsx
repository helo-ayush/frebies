import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ImageResponse } from "next/og";

/**
 * The link-preview card (1200×630) shown when a page is shared on WhatsApp, X, LinkedIn, Slack and in
 * search features. Same look as the site: warm grey paper, ink, coral, wide caps, hairlines, square corners.
 * Rendered at build time, so the fonts and logo are read from the repo.
 */
export const OG_SIZE = { width: 1200, height: 630 };
export const OG_CONTENT_TYPE = "image/png";

const PAPER = "#e9e9e6";
const INK = "#1d1c1f";
const CORAL = "#f2552c";
const MUTED = "#6b6a6e";
const LINE = "#c9c8c3";

const fontDir = join(process.cwd(), "public", "fonts", "edit");
const display = readFileSync(join(fontDir, "montserrat-bold.ttf"));
const body = readFileSync(join(fontDir, "inter-regular.ttf"));
const bodyBold = readFileSync(join(fontDir, "inter-bold.ttf"));
const logoSrc = `data:image/svg+xml;base64,${readFileSync(join(process.cwd(), "app", "icon.svg")).toString("base64")}`;

export type OgCard = {
  /** Small caps label top right, e.g. "01 // IMAGES". */
  eyebrow: string;
  title: string;
  subtitle: string;
  /** Bottom-left note, e.g. "Free · runs in your browser". */
  badge: string;
};

export function ogImage({ eyebrow, title, subtitle, badge }: OgCard): ImageResponse {
  const titleSize = title.length > 28 ? 76 : title.length > 18 ? 92 : 108;

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          background: PAPER,
          color: INK,
          fontFamily: "Inter",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "40px 64px",
            borderBottom: `2px solid ${LINE}`,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
            <img src={logoSrc} width={52} height={52} alt="" />
            <span style={{ fontFamily: "Montserrat", fontSize: 40, letterSpacing: -0.5 }}>frebies</span>
          </div>
          <span style={{ fontSize: 24, color: MUTED, letterSpacing: 2 }}>[{eyebrow.toUpperCase()}]</span>
        </div>

        <div style={{ display: "flex", flexDirection: "column", flex: 1, justifyContent: "center", padding: "0 64px" }}>
          <div style={{ display: "flex", alignItems: "flex-start", gap: 28 }}>
            <div style={{ width: 26, height: 26, background: CORAL, marginTop: titleSize * 0.36 }} />
            <span
              style={{
                fontFamily: "Montserrat",
                fontSize: titleSize,
                lineHeight: 1.02,
                letterSpacing: -1,
                textTransform: "uppercase",
                maxWidth: 1000,
              }}
            >
              {title}
            </span>
          </div>
          <span style={{ fontSize: 36, lineHeight: 1.3, color: MUTED, marginTop: 30, marginLeft: 54, maxWidth: 980 }}>
            {subtitle}
          </span>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "30px 64px",
            borderTop: `2px solid ${LINE}`,
            fontSize: 26,
          }}
        >
          <span style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <span style={{ width: 14, height: 14, background: INK }} />
            {badge}
          </span>
          <span style={{ fontFamily: "InterBold", color: INK }}>frebies.in</span>
        </div>
      </div>
    ),
    {
      ...OG_SIZE,
      fonts: [
        { name: "Montserrat", data: display, weight: 700, style: "normal" },
        { name: "Inter", data: body, weight: 400, style: "normal" },
        { name: "InterBold", data: bodyBold, weight: 700, style: "normal" },
      ],
    },
  );
}
