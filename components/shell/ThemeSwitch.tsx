"use client";

import { Monitor, Moon, Sun } from "lucide-react";
import { setTheme, useThemeChoice, type ThemeChoice } from "./theme";

const OPTIONS: { value: ThemeChoice; label: string; Icon: typeof Sun }[] = [
  { value: "light", label: "Light", Icon: Sun },
  { value: "dark", label: "Dark", Icon: Moon },
  { value: "system", label: "Same as device", Icon: Monitor },
];

/** Light, dark, or whatever the device uses. */
export function ThemeSwitch({ className = "" }: { className?: string }) {
  const choice = useThemeChoice();
  return (
    <div role="radiogroup" aria-label="Theme" className={`flex rounded-md bg-active p-0.5 ${className}`}>
      {OPTIONS.map(({ value, label, Icon }) => {
        const on = choice === value;
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={label}
            title={label}
            onClick={() => setTheme(value)}
            className={`grid h-7 max-lg:h-9 flex-1 place-items-center rounded-sm px-2 transition-colors ${
              on ? "bg-key text-ink shadow-[0_1px_2px_rgb(0_0_0/0.12)]" : "text-faint hover:text-ink"
            }`}
          >
            <Icon size={15} strokeWidth={1.8} aria-hidden />
          </button>
        );
      })}
    </div>
  );
}
