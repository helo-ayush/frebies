import type { Match } from "./find-words";
import type { PageLine } from "./model";

const lengthOf = (line: PageLine) => line.words[line.words.length - 1]?.to ?? 0;
const onLine = (line: PageLine) => `translate(${line.x} ${line.y}) rotate(${(Math.atan2(line.uy, line.ux) * 180) / Math.PI})`;

/** The lines read so far, lit up on the page. */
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
            fill="rgb(242 85 44)"
            fillOpacity={0.2}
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
