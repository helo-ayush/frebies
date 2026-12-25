import type { CSSProperties } from "react";
import type { Match } from "./find-words";
import type { PageLine } from "./model";

const lengthOf = (line: PageLine) => line.words[line.words.length - 1]?.to ?? 0;
const onLine = (line: PageLine) => `translate(${line.x} ${line.y}) rotate(${(Math.atan2(line.uy, line.ux) * 180) / Math.PI})`;

/** The lines read so far, gone over with a marker. */
export function ReadMarks({ lines }: { lines: PageLine[] }) {
  return (
    <>
      {lines.map((line, index) => (
        <g key={index} transform={onLine(line)}>
          <rect
            className="app-read"
            x={-line.size * 0.08}
            y={-line.size * 0.98}
            width={lengthOf(line) + line.size * 0.16}
            height={line.size * 0.96}
            rx={line.size * 0.14}
            fill="rgb(255 190 40)"
            fillOpacity={0.42}
          />
        </g>
      ))}
    </>
  );
}

/** Found words, the current one stronger. */
export function MatchMarks({ matches, current }: { matches: Match[]; current: Match | null }) {
  return (
    <>
      {matches.map((match, index) => {
        const { line, from, to } = match;
        const here = match === current;
        return (
          <g key={index} transform={onLine(line)}>
            <rect
              x={from - line.size * 0.08}
              y={-line.size * 0.98}
              width={to - from + line.size * 0.16}
              height={line.size * 0.98}
              rx={line.size * 0.14}
              fill={here ? "rgb(242 85 44)" : "rgb(255 205 80)"}
              fillOpacity={here ? 0.6 : 0.55}
            />
          </g>
        );
      })}
    </>
  );
}

/** The lamp over a page: the light stands at the lowest line read so far, the paper under it is still in the dark. */
export function PageLamp({ at, waiting, done }: { /** 0 to 1 from the top. */ at: number; waiting?: boolean; done?: boolean }) {
  return (
    <span aria-hidden className="ppr-scan" data-lit={done || undefined} data-wait={waiting || undefined} style={{ "--y": Math.min(1, Math.max(0, at)).toFixed(4) } as CSSProperties}>
      <span className="ppr-scan-dark" />
      <span className="ppr-scan-rail">
        <span className="ppr-scan-glow" />
        <span className="ppr-scan-lamp" />
      </span>
    </span>
  );
}
