import type { ReactNode } from "react";
import { Check } from "lucide-react";
import { formatBytes } from "@/lib/image/encode";

/**
 * Before and after of a finished file, for the line under the download button:
 * both sizes, the difference in words, and a slim bar of what is left.
 */
export function SizeMeter({ before, after, note }: { before: number; after: number; note?: ReactNode }) {
  const change = before > 0 ? Math.round((1 - after / before) * 100) : 0;
  const share = before > 0 && after > 0 ? (Math.min(before, after) / Math.max(before, after)) * 100 : 100;
  const smaller = change > 0;
  return (
    <span className="flex w-full min-w-0 flex-col gap-2 pt-0.5 lg:pb-1.5">
      <span className="fb-num flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate text-muted">
          {formatBytes(before)} <span className="text-faint">→</span>{" "}
          <span className="font-medium text-ink">{formatBytes(after)}</span>
        </span>
        <span className={`shrink-0 font-medium ${smaller ? "text-success" : "text-muted"}`}>
          {smaller ? `${change}% smaller` : change < 0 ? `${Math.abs(change)}% larger` : "Same size"}
        </span>
      </span>
      <span aria-hidden className={`flex h-1 gap-[3px] overflow-hidden rounded-full ${smaller ? "" : "bg-active"}`}>
        <span
          key={`${before}-${after}`}
          className={`app-meter block h-full shrink-0 rounded-full ${smaller ? "bg-ink" : "bg-faint"}`}
          style={{ width: `${Math.max(2, share)}%` }}
        />
        {/* What was saved, in green; the bar beside it is the new file. */}
        {smaller ? <span className="block h-full min-w-0 flex-1 rounded-full bg-success/55" /> : null}
      </span>
      {note ? <span className="min-w-0 truncate">{note}</span> : null}
    </span>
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
