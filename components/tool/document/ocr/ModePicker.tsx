import type { OcrMode } from "./model";

const MODES: { id: OcrMode; title: string; detail: string }[] = [
  { id: "searchable", title: "Searchable PDF", detail: "The same pages, with words you can search, select and copy" },
  { id: "text", title: "Plain text", detail: "Only the words, to copy and paste anywhere" },
];

/** The one choice that matters: the PDF back with real text in it, or the text on its own. */
export function ModePicker({ value, onChange }: { value: OcrMode; onChange: (mode: OcrMode) => void }) {
  return (
    <div role="radiogroup" aria-label="What you get" className="grid gap-2.5 max-lg:grid-cols-2 max-[420px]:grid-cols-1">
      {MODES.map((mode) => {
        const on = mode.id === value;
        return (
          <button
            key={mode.id}
            type="button"
            role="radio"
            aria-checked={on}
            data-light
            onClick={() => onChange(mode.id)}
            className={`app-light group flex items-center gap-4 overflow-hidden rounded-xl border bg-raised py-3.5 pl-4 pr-3.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ink ${
              on ? "border-ink" : "border-line-strong hover:border-faint"
            }`}
          >
            <Drawing mode={mode.id} on={on} />
            <span className="min-w-0 flex-1">
              <span className="block text-[14.5px] font-semibold tracking-[-0.01em]">{mode.title}</span>
              <span className="mt-1 block text-[13px] leading-snug text-muted">{mode.detail}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** A page with one word selected; or the words lifted off it. */
function Drawing({ mode, on }: { mode: OcrMode; on: boolean }) {
  const ink = on ? "text-ink" : "text-faint group-hover:text-muted";
  const accent = on ? "rgb(var(--c-accent))" : "currentColor";
  if (mode === "searchable") {
    return (
      <svg aria-hidden width="46" height="56" viewBox="0 0 46 56" fill="none" className={`shrink-0 transition-colors ${ink}`}>
        <path d="M1 6a5 5 0 0 1 5-5h23l11 11v38a5 5 0 0 1-5 5H6a5 5 0 0 1-5-5V6Z" stroke="currentColor" strokeWidth="1.6" />
        <path d="M29 1v7a4 4 0 0 0 4 4h7" stroke="currentColor" strokeWidth="1.6" />
        <path d="M9 20h16M9 41h20M9 48h12" stroke="currentColor" strokeOpacity="0.45" strokeWidth="2.6" strokeLinecap="round" />
        <rect
          x="7"
          y="26"
          width="22"
          height="9.4"
          rx="2"
          fill={accent}
          fillOpacity={on ? 0.32 : 0.2}
          className="origin-left transition-transform duration-300 ease-out [transform-box:fill-box] group-hover:scale-x-[1.24] motion-reduce:transition-none"
        />
        <path d="M10 30.7h15" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
        <path
          d="M29.6 24.4v12.6M27.4 24h4.4M27.4 37.4h4.4"
          stroke={accent}
          strokeWidth="1.6"
          strokeLinecap="round"
          className="transition-transform duration-300 ease-out group-hover:translate-x-[5.3px] motion-reduce:transition-none"
        />
      </svg>
    );
  }
  return (
    <svg aria-hidden width="46" height="56" viewBox="0 0 46 56" fill="none" className={`shrink-0 transition-colors ${ink}`}>
      <rect x="1" y="1" width="28" height="38" rx="5" stroke="currentColor" strokeOpacity="0.4" strokeWidth="1.6" strokeDasharray="3 3.4" />
      <g className="transition-transform duration-300 ease-out group-hover:translate-x-[2px] group-hover:translate-y-[2px] motion-reduce:transition-none">
        <rect x="10" y="13" width="34" height="42" rx="5" fill="rgb(var(--c-raised))" stroke="currentColor" strokeWidth="1.6" />
        <path d="M17.5 22.5h19M17.5 29.5h15M17.5 36.5h19" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
        <path d="M17.5 43.5h9" stroke={accent} strokeWidth="2.6" strokeLinecap="round" />
      </g>
    </svg>
  );
}
