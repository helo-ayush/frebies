/** Covers a stage while a file is held over it. */
export function DropOver({ label = "Drop to add" }: { label?: string }) {
  return (
    <div className="pointer-events-none absolute inset-0 z-30 bg-canvas/80 p-3 sm:p-5">
      <div className="grid h-full place-items-center rounded-2xl border-2 border-dashed border-accent bg-accent-soft/80">
        <p className="px-6 text-center text-[20px] font-semibold tracking-[-0.015em]">{label}</p>
      </div>
    </div>
  );
}
