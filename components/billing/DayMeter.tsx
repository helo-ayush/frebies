import "./billing.css";

/**
 * Today's daily credits, one small coin each: whole ones are left, rings are spent. The number is always written
 * next to it, so it is hidden from screen readers.
 */
export function DayMeter({ left, perDay, className = "" }: { left: number; perDay: number; className?: string }) {
  if (!(perDay > 0)) return null;
  const count = Math.min(perDay, 20);
  const filled = Math.round((Math.min(Math.max(left, 0), perDay) / perDay) * count);
  return (
    <span aria-hidden className={`bl-day ${className}`}>
      {Array.from({ length: count }, (_, index) => (
        <i key={index} data-spent={index >= filled ? "" : undefined} />
      ))}
    </span>
  );
}
