/**
 * Today's daily credits as one small mark per credit: filled ones are left, pale ones are spent. The number
 * is always written next to it, so it is hidden from screen readers.
 */
export function DayMeter({ left, perDay, className = "h-2" }: { left: number; perDay: number; className?: string }) {
  if (!(perDay > 0)) return null;
  const count = Math.min(perDay, 20);
  const filled = Math.round((Math.min(Math.max(left, 0), perDay) / perDay) * count);
  return (
    <span aria-hidden className={`flex gap-[3px] ${className}`}>
      {Array.from({ length: count }, (_, index) => (
        <span
          key={index}
          className={`min-w-0 flex-1 rounded-[2px] transition-colors duration-200 ${index < filled ? "bg-accent" : "bg-line-strong/70"}`}
        />
      ))}
    </span>
  );
}
