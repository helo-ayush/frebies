import type { ReactNode } from "react";
import { Check } from "lucide-react";
import { Outcome } from "@/components/tool/kit/Outcome";
import { formatBytes } from "@/lib/image/encode";

/** Before and after of a finished file, under the download button: the difference in big figures, then both sizes. */
export function SizeMeter({ before, after, note }: { before: number; after: number; note?: ReactNode }) {
  const change = before > 0 ? Math.round((1 - after / before) * 100) : 0;
  const sizes = (
    <>
      {formatBytes(before)} <span className="text-faint">→</span> <span className="text-ink">{formatBytes(after)}</span>
      {note ? <span className="text-faint"> · {note}</span> : null}
    </>
  );
  if (change === 0) return <Outcome value={after} figure={formatBytes(after)} word="same size" line={note} />;
  return change > 0 ? (
    <Outcome value={change} figure={`${change}%`} word="smaller" line={sizes} share={after / before} />
  ) : after >= before * 2 ? (
    // "1361% larger" says less than "15 times the size".
    <Outcome value={after / before} figure={`${(after / before).toFixed(after < before * 10 ? 1 : 0)}×`} word="the size" line={sizes} />
  ) : (
    <Outcome value={-change} figure={`${-change}%`} word="larger" line={sizes} />
  );
}

/** A finished job in one line, with the check that says so. */
export function DoneLine({ children }: { children: ReactNode }) {
  return (
    <span className="fb-num flex w-full min-w-0 items-center gap-2 text-muted">
      <span aria-hidden className="grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full bg-success-soft text-success">
        <Check size={12} strokeWidth={2.8} />
      </span>
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
}
