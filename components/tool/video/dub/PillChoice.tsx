"use client";

import { ChevronDown } from "lucide-react";
import "./dub.css";

/** A soft pill that opens the system's own list: right for a few quiet choices, on a phone too. */
export function PillChoice<T extends string>({
  label,
  value,
  options,
  onChange,
  className = "",
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <span className={`dub-choice ${className}`}>
      <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value as T)} className="fb-bare">
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDown size={16} aria-hidden />
    </span>
  );
}
