import { Plus } from "lucide-react";

/** Covers a stage while a file is held over it. */
export function DropOver({ label = "Drop to add" }: { label?: string }) {
  return (
    <div className="pointer-events-none absolute inset-0 z-30 bg-canvas/90 p-3 sm:p-5">
      <div className="flex h-full flex-col items-center justify-center gap-4 rounded-2xl border-2 border-dashed border-accent bg-accent-soft/90">
        <span className="app-float grid h-12 w-12 place-items-center rounded-xl bg-raised text-accent-text">
          <Plus size={22} strokeWidth={2} aria-hidden />
        </span>
        <p className="px-6 text-center text-[20px] font-semibold leading-tight tracking-[-0.02em]">{label}</p>
      </div>
    </div>
  );
}
