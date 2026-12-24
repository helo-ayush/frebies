import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";

const DOT = {
  ready: "bg-success ring-success/20",
  booting: "animate-pulse bg-accent ring-accent/25 motion-reduce:animate-none",
  error: "bg-danger ring-danger/20",
  asleep: "bg-faint ring-faint/20",
} as const;

/** Last line of an AI studio's rail: is its server awake, and a key to wake it. */
export function EngineRow({
  state,
  label,
  actionLabel,
  onAction,
  busy = false,
  icon,
}: {
  state: keyof typeof DOT;
  label: ReactNode;
  actionLabel?: string;
  onAction?: () => void;
  busy?: boolean;
  icon?: ReactNode;
}) {
  return (
    <div className="-mx-4 mt-3 flex min-h-[52px] items-center justify-between gap-3 border-t border-line px-4 pt-3 text-[13px] text-muted sm:-mx-5 sm:px-5">
      <span role="status" className="flex min-w-0 items-center gap-2.5">
        <span aria-hidden className={`mx-[3px] h-[7px] w-[7px] shrink-0 rounded-full ring-[3px] ${DOT[state]}`} />
        <span className="fb-num min-w-0">{label}</span>
      </span>
      {actionLabel && onAction ? (
        <button
          type="button"
          onClick={onAction}
          disabled={busy}
          className="-mr-2.5 inline-flex h-9 shrink-0 items-center gap-2 rounded-md px-2.5 text-[13px] font-semibold max-lg:h-10 text-ink transition-colors hover:bg-hover disabled:pointer-events-none disabled:opacity-50"
        >
          {busy ? <Loader2 size={14} className="animate-spin" aria-hidden /> : icon}
          {actionLabel}
        </button>
      ) : null}
    </div>
  );
}
