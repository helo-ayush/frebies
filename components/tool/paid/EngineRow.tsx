import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import "./paid.css";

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
    <div className="pd-engine">
      <span role="status" className="flex min-w-0 items-center gap-2.5">
        <span aria-hidden className={`mx-[3px] h-[7px] w-[7px] shrink-0 rounded-full ring-[3px] ${DOT[state]}`} />
        <span className="fb-num min-w-0">{label}</span>
      </span>
      {actionLabel && onAction ? (
        <button
          type="button"
          onClick={onAction}
          disabled={busy}
        >
          {busy ? <Loader2 size={15} className="animate-spin" aria-hidden /> : icon}
          {actionLabel}
        </button>
      ) : null}
    </div>
  );
}
