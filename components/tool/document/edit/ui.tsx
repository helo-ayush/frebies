"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Pipette } from "lucide-react";
import "./edit.css";

/** Small controls of the editor's bars. None of them take the caret out of the text being edited. */

/** Shapes the bars, panels and dialogs share. */
export const QUIET = "ped-soft";
/** Choices on one soft track, the picked one raised. */
export const TRACK = "flex rounded-full bg-active p-[3px]";
export const segment = (on: boolean) =>
  `inline-flex h-8 items-center justify-center whitespace-nowrap rounded-full px-3.5 text-[13.5px] font-medium transition-colors [@media(pointer:coarse)]:h-10 ${
    on ? "bg-key text-ink shadow-[var(--key-shadow)]" : "text-muted hover:text-ink"
  }`;
const keepCaret = (event: { preventDefault: () => void; pointerType?: string }) => event.preventDefault();

export function BarButton({
  label,
  hint,
  active,
  disabled,
  onClick,
  children,
  className = "",
  slot,
  sound,
}: {
  label: string;
  /** Keyboard shortcut. */
  hint?: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
  className?: string;
  slot?: string;
  sound?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      title={hint ? `${label} (${hint})` : label}
      disabled={disabled}
      data-slot={slot}
      data-sound={sound}
      onMouseDown={keepCaret}
      onClick={onClick}
      className={`ped-round ${className}`}
    >
      {children}
    </button>
  );
}

/** A word and an icon, for the things that are not obvious from a picture. */
export function BarText({
  label,
  onClick,
  icon,
  disabled,
  danger,
  active,
  title,
  sound,
}: {
  label: string;
  active?: boolean;
  onClick: () => void;
  icon?: ReactNode;
  disabled?: boolean;
  danger?: boolean;
  title?: string;
  sound?: string;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      title={title}
      aria-pressed={active}
      data-sound={sound}
      onMouseDown={keepCaret}
      onClick={onClick}
      className={`ped-text ${danger ? "hover:!bg-danger-soft hover:text-danger" : ""}`}
    >
      {icon ? <span className={`grid shrink-0 place-items-center ${active ? "" : "text-muted"}`}>{icon}</span> : null}
      {label}
    </button>
  );
}

/** Says that a key opens a panel below it. */
export const Caret = ({ open, size = 12 }: { open?: boolean; size?: number }) => (
  <ChevronDown
    size={size}
    aria-hidden
    className={`shrink-0 opacity-60 transition-transform duration-200 ${open ? "rotate-180" : ""}`}
  />
);

export const Rule = () => <span aria-hidden className="mx-1.5 h-[18px] w-px shrink-0 bg-line-strong/60" />;

/** The title of a panel, the same in every one of them. */
export const PopHead = ({ children, aside }: { children: ReactNode; aside?: ReactNode }) => (
  <div className="flex items-baseline justify-between gap-3 px-5 pb-3 pt-[18px]">
    <p className="app-h3 !leading-6">{children}</p>
    {aside ? <span className="fb-num text-[13px] leading-5 text-muted">{aside}</span> : null}
  </div>
);

/** Names a few rows inside a panel. */
export const Head = ({ children }: { children: ReactNode }) => (
  <p className="px-5 pb-1.5 pt-4 text-[13px] text-faint">
    {children}
  </p>
);

/** A panel that opens under its button, above everything, and closes when left. */
export function Pop({
  button,
  children,
  width = 220,
  label,
  align = "left",
}: {
  button: (open: boolean, toggle: () => void, ref: RefObject<HTMLButtonElement>) => ReactNode;
  children: (close: () => void) => ReactNode;
  width?: number;
  label: string;
  align?: "left" | "right";
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number; max: number; up: boolean; from: number } | null>(null);
  const close = useCallback(() => setOpen(false), []);
  // Inside a dialog the panel has to be part of it: everything else is out of reach then.
  const host = open && typeof document !== "undefined" ? (anchor.current?.closest("dialog") ?? document.body) : null;

  useLayoutEffect(() => {
    if (!open) return;
    const put = () => {
      const rect = anchor.current?.getBoundingClientRect();
      if (!rect) return;
      const room = window.innerWidth - width - 8;
      const below = window.innerHeight - rect.bottom - 16;
      const above = rect.top - 16;
      const height = panel.current?.scrollHeight ?? 200;
      const up = below < Math.min(height, 220) && above > below;
      const max = Math.max(140, up ? above : below);
      const left = Math.max(8, Math.min(room, align === "right" ? rect.right - width : rect.left));
      setPlace({
        left,
        top: up ? Math.max(8, rect.top - 8 - Math.min(height + 2, max)) : rect.bottom + 8,
        max,
        up,
        // It grows out of the middle of its key.
        from: rect.left + rect.width / 2 - left,
      });
    };
    put();
    window.addEventListener("resize", put);
    return () => window.removeEventListener("resize", put);
  }, [open, width, align]);

  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panel.current?.contains(target) || anchor.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setOpen(false);
      anchor.current?.focus();
    };
    const gone = (event: Event) => {
      if (panel.current && event.target instanceof Node && panel.current.contains(event.target)) return;
      setOpen(false);
    };
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", gone, true);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", gone, true);
    };
  }, [open]);

  return (
    <>
      {button(open, () => setOpen((value) => !value), anchor as RefObject<HTMLButtonElement>)}
      {open && host
        ? createPortal(
            <div
              ref={panel}
              role="group"
              aria-label={label}
              data-editor-panel
              data-up={place?.up || undefined}
              data-placed={place ? "" : undefined}
              className="ped-pop"
              style={{
                left: place?.left ?? -9999,
                top: place?.top ?? 0,
                width,
                maxHeight: place?.max,
                ["--ped-from" as string]: `${place?.from ?? 0}px`,
              }}
            >
              {children(close)}
            </div>,
            host,
          )
        : null}
    </>
  );
}

export function MenuRow({
  label,
  hint,
  icon,
  active,
  on,
  onClick,
  sound,
}: {
  label: ReactNode;
  hint?: string;
  /** For a setting: the row ends in a small switch. */
  on?: boolean;
  icon?: ReactNode;
  active?: boolean;
  onClick: () => void;
  sound?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={on ?? active}
      data-sound={sound}
      onMouseDown={keepCaret}
      onClick={onClick}
      className={`ped-row ${active ? "is-on" : ""}`}
    >
      {icon ? (
        <span className={`grid min-w-5 shrink-0 place-items-center ${active ? "" : "text-muted"}`}>{icon}</span>
      ) : null}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {hint ? <span className="fb-num shrink-0 text-[12.5px] text-faint">{hint}</span> : null}
      {on === undefined ? null : (
        <span aria-hidden data-on={on || undefined} className="ped-switch">
          <span />
        </span>
      )}
    </button>
  );
}

// ---------------------------------------------------------------- colour

const SWATCHES = [
  "#000000",
  "#1d1c1f",
  "#57565c",
  "#a5a4a2",
  "#ffffff",
  "#d8431b",
  "#f2552c",
  "#f59e0b",
  "#ffd23f",
  "#7ac943",
  "#16803c",
  "#0f8a8a",
  "#1c7ed6",
  "#1e3a8a",
  "#7c3aed",
  "#d6336c",
];

type Dropper = { open: () => Promise<{ sRGBHex: string }> };

export function ColorPick({
  label,
  value,
  onChange,
  onNone,
  icon,
  disabled,
}: {
  label: string;
  value: string | null;
  onChange: (value: string) => void;
  /** Offers "none", for fills and outlines. */
  onNone?: () => void;
  icon?: ReactNode;
  disabled?: boolean;
}) {
  const [canPick, setCanPick] = useState(false);
  useEffect(() => setCanPick("EyeDropper" in window), []);
  return (
    <Pop
      label={label}
      width={252}
      button={(open, toggle, ref) => (
        <button
          ref={ref}
          type="button"
          aria-label={label}
          aria-expanded={open}
          title={label}
          disabled={disabled}
          onMouseDown={keepCaret}
          onClick={toggle}
          className={`ped-text !gap-1.5 !px-2.5 ${open ? "bg-hover" : ""}`}
        >
          {icon ? <span className="grid place-items-center">{icon}</span> : null}
          <span
            className={`block h-5 w-5 rounded-full border border-ink/20 ${value ? "" : "bg-white bg-[linear-gradient(to_top_right,transparent_calc(50%-1px),#d8431b_calc(50%-1px),#d8431b_calc(50%+1px),transparent_calc(50%+1px))]"}`}
            style={value ? { background: value } : undefined}
          />
          <Caret open={open} />
        </button>
      )}
    >
      {(close) => (
        <>
        <PopHead>{label}</PopHead>
        <div className="px-5 pb-5">
          <div className="grid grid-cols-8 gap-[9px]">
            {SWATCHES.map((color) => (
              <button
                key={color}
                type="button"
                aria-label={color}
                data-sound="select"
                onMouseDown={keepCaret}
                onClick={() => {
                  onChange(color);
                  close();
                }}
                className={`aspect-square rounded-full border border-ink/15 transition-transform duration-300 [transition-timing-function:var(--ped-spring)] hover:scale-125 active:scale-95 motion-reduce:transition-none ${value?.toLowerCase() === color ? "ring-2 ring-ink ring-offset-2 ring-offset-raised" : ""}`}
                style={{ background: color }}
              />
            ))}
          </div>
          <div className="mt-4 flex items-center gap-2">
            <label className="ped-tile flex h-10 min-w-0 flex-1 cursor-pointer items-center gap-2 px-3 text-[13.5px]">
              <input
                type="color"
                value={value ?? "#000000"}
                onChange={(event) => onChange(event.target.value)}
                className="h-5 w-6 cursor-pointer border-0 bg-transparent p-0"
                aria-label={`${label}, any colour`}
              />
              <span className="fb-num truncate uppercase">{value ?? "Any"}</span>
            </label>
            {canPick ? (
              <button
                type="button"
                title="Pick a colour from the screen"
                aria-label="Pick a colour from the screen"
                onMouseDown={keepCaret}
                onClick={() => {
                  const Ctor = (window as unknown as { EyeDropper: new () => Dropper }).EyeDropper;
                  void new Ctor()
                    .open()
                    .then((result) => onChange(result.sRGBHex))
                    .catch(() => undefined);
                }}
                className="ped-tile grid h-10 w-10 shrink-0 place-items-center"
              >
                <Pipette size={15} aria-hidden />
              </button>
            ) : null}
          </div>
          {onNone ? (
            <button
              type="button"
              onMouseDown={keepCaret}
              onClick={() => {
                onNone();
                close();
              }}
              className="-mx-3 -mb-2 mt-2 flex h-10 w-[calc(100%+24px)] items-center justify-between rounded-[14px] px-3 text-[14px] transition-colors hover:bg-hover"
            >
              None
              {value === null ? <Check size={15} strokeWidth={2} aria-hidden /> : null}
            </button>
          ) : null}
        </div>
        </>
      )}
    </Pop>
  );
}

// ---------------------------------------------------------------- numbers

/** A number with steps and a list of common values. */
export function NumberBox({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
  width = 52,
  presets,
  suffix,
  onDone,
  disabled,
}: {
  label: string;
  value: number | null;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step?: number;
  width?: number;
  presets?: readonly number[];
  suffix?: string;
  /** Enter was pressed: give the caret back. */
  onDone?: () => void;
  disabled?: boolean;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const shown = value === null ? "" : String(Math.round(value * 100) / 100);
  const set = (next: number) => {
    if (Number.isFinite(next)) onChange(Math.min(max, Math.max(min, Math.round(next * 100) / 100)));
  };
  const take = () => {
    if (typed !== null && typed.trim() !== "") set(Number.parseFloat(typed));
    setTyped(null);
  };
  return (
    <span className="ped-num">
      <input
        aria-label={label}
        title={label}
        inputMode="decimal"
        disabled={disabled}
        value={typed ?? shown}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setTyped(event.target.value.replace(/[^\d.-]/g, ""))}
        onBlur={take}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            take();
            onDone?.();
          } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            setTyped(null);
            set((value ?? 0) + (event.key === "ArrowUp" ? step : -step));
          } else if (event.key === "Escape") {
            setTyped(null);
            onDone?.();
          }
        }}
        className="fb-num h-full bg-transparent px-2.5 text-[14px] text-ink outline-none focus-visible:outline-none disabled:opacity-40"
        style={{ width }}
      />
      {suffix ? <span className="pr-3 text-[13px] text-faint">{suffix}</span> : null}
      {presets ? (
        <Pop
          label={label}
          width={96}
          button={(open, toggle, ref) => (
            <button
              ref={ref}
              type="button"
              aria-label={`${label} list`}
              aria-expanded={open}
              disabled={disabled}
              onMouseDown={keepCaret}
              onClick={toggle}
              className="grid h-full w-7 place-items-center pr-1 disabled:opacity-40"
            >
              <Caret open={open} />
            </button>
          )}
        >
          {(close) =>
            presets.map((preset) => (
              <button
                key={preset}
                type="button"
                data-sound="select"
                onMouseDown={keepCaret}
                onClick={() => {
                  set(preset);
                  close();
                }}
                className={`ped-row fb-num !min-h-[34px] ${value === preset ? "is-on" : ""}`}
              >
                {preset}
              </button>
            ))
          }
        </Pop>
      ) : null}
    </span>
  );
}

export function Slider({
  label,
  value,
  onChange,
  min,
  max,
  step,
  format,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
}) {
  return (
    <label className="block px-5 py-3 text-[14px] last:pb-5 [&:first-child]:pt-[18px]">
      <span className="flex justify-between gap-3">
        {label}
        <span className="fb-num text-muted">{format(value)}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="range mt-3 w-full"
        style={{ ["--fill" as string]: `${((value - min) / (max - min)) * 100}%` }}
      />
    </label>
  );
}
