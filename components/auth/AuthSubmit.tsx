"use client";

import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";

/** The one loud button of an auth form. */
export function AuthSubmit({
  label,
  busyLabel,
  busy,
  disabled,
}: {
  label: string;
  busyLabel?: string;
  busy?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="submit"
      disabled={Boolean(disabled || busy)}
      aria-busy={busy || undefined}
      className="fb-run"
    >
      {busy ? <span aria-hidden className="fb-run-fill" style={{ width: "100%" }} /> : null}
      {busy ? (
        <span className="fb-run-icon">
          <Loader2 className="animate-spin" aria-hidden />
        </span>
      ) : null}
      <span className="fb-run-label">{busy ? (busyLabel ?? label) : label}</span>
    </button>
  );
}

/** Labelled field. */
export function AuthField({
  id,
  label,
  children,
  hint,
}: {
  id: string;
  label: ReactNode;
  children: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 flex items-baseline justify-between text-[14px] font-medium">
        {label}
        {hint ? <span className="text-[13px] font-normal text-faint">{hint}</span> : null}
      </label>
      {children}
    </div>
  );
}

/** Password box with a show / hide key. */
export function PasswordInput({
  id,
  value,
  onChange,
  shown,
  onToggle,
  placeholder,
  autoComplete,
  minLength,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  shown: boolean;
  onToggle: () => void;
  placeholder: string;
  autoComplete: "current-password" | "new-password";
  minLength?: number;
}) {
  return (
    <div className="relative">
      <input
        id={id}
        type={shown ? "text" : "password"}
        autoComplete={autoComplete}
        required
        minLength={minLength}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="fb-input !h-11 !pr-[68px] !text-[16px]"
      />
      <button
        type="button"
        onClick={onToggle}
        aria-label={shown ? "Hide password" : "Show password"}
        aria-pressed={shown}
        className="absolute right-0.5 top-0.5 h-10 w-[58px] rounded-md text-[13.5px] font-medium text-muted transition-colors hover:text-ink"
      >
        {shown ? "Hide" : "Show"}
      </button>
    </div>
  );
}
