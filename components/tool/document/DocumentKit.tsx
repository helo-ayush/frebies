"use client";

import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Note } from "@/components/tool/kit";
import { RailSwitch } from "@/components/tool/studio/RailSwitch";

const FIELD_LABEL = "block text-[13.5px] font-medium";

export function SelectRow({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: string[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="block">
      <span className={FIELD_LABEL}>{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)} className="fb-input mt-2 cursor-pointer">
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </label>
  );
}

export function ToggleRow({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return <RailSwitch label={label} description={description} checked={checked} onChange={onChange} />;
}

export function TextRow({
  label,
  value,
  onChange,
  placeholder,
  hint,
  inputMode,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  hint?: string;
  inputMode?: "text" | "numeric";
}) {
  return (
    <label className="block">
      <span className={FIELD_LABEL}>{label}</span>
      <input
        type="text"
        value={value}
        inputMode={inputMode}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className="fb-input mt-2"
      />
      {hint ? <span className="mt-2 block text-[13px] leading-snug text-faint">{hint}</span> : null}
    </label>
  );
}

/** A short "this is a preview" note used beside run buttons. */
export function PreviewNote({ children }: { children: ReactNode }) {
  return <Note tone="warn">{children}</Note>;
}

/** Fills a stage while a file is being read. */
export function StageWait({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="grid min-h-[220px] flex-1 place-items-center p-6 text-[14px] text-muted">
      <span className="flex items-center gap-2.5">
        <Loader2 size={16} className="animate-spin" aria-hidden />
        {children}
      </span>
    </div>
  );
}

/** Fills a stage when a file could not be opened. */
export function StageProblem({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-[220px] flex-1 place-items-center p-4 sm:p-6">
      <Note tone="error" className="max-w-[460px]">
        {children}
      </Note>
    </div>
  );
}
