import type { KeyboardEvent } from "react";
import type { OcrMode } from "./model";
import "../paper.css";

const MODES: { id: OcrMode; title: string; detail: string }[] = [
  { id: "searchable", title: "Searchable PDF", detail: "The same pages, with words you can search and copy" },
  { id: "text", title: "Plain text", detail: "Just the words, to paste anywhere" },
];

/** The one choice that matters: the PDF back with real text in it, or the text on its own. */
export function ModePicker({ value, onChange }: { value: OcrMode; onChange: (mode: OcrMode) => void }) {
  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, id: OcrMode) {
    if (!/^Arrow/.test(event.key)) return;
    event.preventDefault();
    onChange(id === "searchable" ? "text" : "searchable");
    ((event.currentTarget.nextElementSibling ?? event.currentTarget.previousElementSibling) as HTMLElement | null)?.focus();
  }
  return (
    <div role="radiogroup" aria-label="What you get" className="grid gap-2 max-lg:grid-cols-2 max-[420px]:grid-cols-1">
      {MODES.map((mode) => {
        const on = mode.id === value;
        return (
          <button
            key={mode.id}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(mode.id)}
            onKeyDown={(event) => onKeyDown(event, mode.id)}
            className={`app-key group flex items-center gap-4 py-4 pl-4 pr-3 text-left ${on ? "is-on" : ""}`}
          >
            <Drawing mode={mode.id} />
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-medium tracking-[-0.01em]">{mode.title}</span>
              <span className="mt-1 block text-[13.5px] font-normal leading-snug text-muted">{mode.detail}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** A page with a word marked on it; or the words on their own, off the page. */
function Drawing({ mode }: { mode: OcrMode }) {
  return (
    <span aria-hidden className="ppr-mini !h-[62px] !w-[48px] shrink-0">
      <svg viewBox="0 0 48 62" fill="none">
        {mode === "searchable" ? (
          <>
            <rect width="46" height="61" rx="4" fill="#fffdf8" />
            <path d="M8 12h18M8 41h27M8 50h20" stroke="#d9ccb0" strokeWidth="3.4" strokeLinecap="round" />
            <rect x="5" y="20.5" width="27" height="13" rx="2.6" fill="#ffc83d" className="origin-left transition-transform duration-300 ease-out [transform-box:fill-box] group-hover:scale-x-[1.22] motion-reduce:transition-none" />
            <path d="M9 27h19" stroke="#1f1500" strokeWidth="3.6" strokeLinecap="round" />
          </>
        ) : (
          <>
            <rect x="1" width="33" height="44" rx="4" fill="#fffdf8" opacity="0.5" />
            <g className="transition-transform duration-300 ease-out group-hover:translate-x-[2px] group-hover:translate-y-[2px] motion-reduce:transition-none">
              <rect x="10" y="14" width="37" height="47" rx="4" fill="#fffdf8" />
              <path d="M17 25h23M17 34h17M17 43h23M17 52h11" stroke="#1f1500" strokeWidth="3.4" strokeLinecap="round" />
            </g>
          </>
        )}
      </svg>
    </span>
  );
}
