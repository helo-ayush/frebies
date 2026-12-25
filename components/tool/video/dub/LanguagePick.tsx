"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Plus, X } from "lucide-react";
import {
  DUB_SOURCE_LANGUAGES,
  DUB_TARGET_LANGUAGES,
  MAX_DUB_LANGUAGES_PER_RUN,
  type DubLanguageCode,
  type DubSettings,
  type DubTargetLanguageCode,
} from "@/lib/video/dub-types";
import { PillChoice } from "./PillChoice";
import "./dub.css";

const RECENT_KEY = "frebies.dub.recentTargetLangs.v1";
const RECENT_DEFAULT: DubTargetLanguageCode[] = ["en", "hi", "es"];
/** Fills the keys after the ones picked lately. */
const COMMON: DubTargetLanguageCode[] = ["en", "hi", "es", "fr", "ar", "ja", "de", "pt", "zh"];
const KEYS = 6;

type Target = (typeof DUB_TARGET_LANGUAGES)[number];
const byCode = (code: string): Target | undefined => DUB_TARGET_LANGUAGES.find((l) => l.code === code);

function readRecent(): DubTargetLanguageCode[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(RECENT_KEY) || "[]");
    const mine = Array.isArray(parsed) ? parsed.filter((c): c is DubTargetLanguageCode => typeof c === "string" && Boolean(byCode(c))) : [];
    return Array.from(new Set([...mine, ...RECENT_DEFAULT])).slice(0, 3);
  } catch {
    return RECENT_DEFAULT;
  }
}

const withCommon = (recent: DubTargetLanguageCode[]) => Array.from(new Set([...recent, ...COMMON])).slice(0, KEYS);

/**
 * What to dub into: big keys in each language's own writing, all of them in a list to search, and more languages for the
 * same run. A key replaces the language; adding one more (which costs more) is always its own press.
 */
export function LanguagePick({ settings, onChange }: { settings: DubSettings; onChange: (patch: Partial<DubSettings>) => void }) {
  const [recent, setRecent] = useState(RECENT_DEFAULT);
  /** The keys stay where they are while the page is open; only a language from the list takes a place. */
  const [keys, setKeys] = useState<DubTargetLanguageCode[]>(() => withCommon(RECENT_DEFAULT));
  const [list, setList] = useState<null | "pick" | "add">(null);
  useEffect(() => {
    const saved = readRecent();
    setRecent(saved);
    setKeys(withCommon(saved));
  }, []);

  const extras = settings.extraTargetLanguages ?? [];
  const target = settings.targetLanguage;
  const shown = keys.includes(target) ? keys : [target, ...keys.slice(0, KEYS - 1)];
  const full = 1 + extras.length >= MAX_DUB_LANGUAGES_PER_RUN;

  function pick(code: DubTargetLanguageCode) {
    const next = [code, ...recent.filter((c) => c !== code)].slice(0, 3);
    setRecent(next);
    if (!shown.includes(code)) setKeys([code, ...shown.slice(0, KEYS - 1)]);
    else setKeys(shown);
    try {
      window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    } catch {
      // The list is only a convenience.
    }
    // The main language is never also an extra one.
    onChange({ targetLanguage: code, extraTargetLanguages: extras.filter((c) => c !== code) });
  }

  const add = (code: DubTargetLanguageCode) => {
    onChange({ extraTargetLanguages: [...extras, code] });
    if (extras.length + 2 >= MAX_DUB_LANGUAGES_PER_RUN) setList(null);
  };

  return (
    <div className="space-y-2.5" data-room="video">
      <div role="group" aria-label="Dub into" className="dub-tongues">
        {shown.map((code) => {
          const lang = byCode(code);
          if (!lang) return null;
          const on = code === target;
          return (
            <button
              key={code}
              type="button"
              aria-pressed={on}
              aria-label={lang.label}
              disabled={lang.indexttsSupported === false}
              onClick={() => pick(code)}
              className={`dub-tongue ${on ? "is-on" : ""}`}
            >
              <b lang={code}>{lang.nativeName}</b>
              {lang.nativeName === lang.label ? null : <span>{lang.label}</span>}
            </button>
          );
        })}
      </div>

      <button type="button" aria-expanded={list === "pick"} onClick={() => setList(list === "pick" ? null : "pick")} className="dub-wide">
        All {DUB_TARGET_LANGUAGES.length} languages
        <ChevronDown size={17} aria-hidden />
      </button>
      {list === "pick" ? (
        <LanguageList
          label="All languages"
          current={target}
          options={DUB_TARGET_LANGUAGES.filter((l) => l.indexttsSupported !== false)}
          onPick={(code) => {
            pick(code);
            setList(null);
          }}
          onClose={() => setList(null)}
        />
      ) : null}

      {/* More languages from the same upload: the voice is separated and transcribed once for all of them. */}
      {extras.length > 0 ? (
        <ul aria-label="Also dub into" className="dub-also">
          {extras.map((code) => {
            const lang = byCode(code);
            return (
              <li key={code}>
                <span lang={code} title={lang?.label}>{lang?.nativeName ?? code}</span>
                <button
                  type="button"
                  aria-label={`Remove ${lang?.label ?? code}`}
                  onClick={() => onChange({ extraTargetLanguages: extras.filter((c) => c !== code) })}
                >
                  <X size={15} aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      {full ? null : (
        <button type="button" aria-expanded={list === "add"} onClick={() => setList(list === "add" ? null : "add")} className="dub-wide">
          <Plus size={17} aria-hidden />
          {extras.length > 0 ? "Add another language" : "Add a second language"}
        </button>
      )}
      {list === "add" ? (
        <LanguageList
          label="Add a language"
          options={DUB_TARGET_LANGUAGES.filter((l) => l.indexttsSupported !== false && l.code !== target && !extras.includes(l.code))}
          onPick={add}
          onClose={() => setList(null)}
        />
      ) : null}

      <div className="flex items-center justify-between gap-3 pt-2">
        <span className="shrink-0 text-[14px] font-medium">Spoken language</span>
        <PillChoice
          label="Spoken in"
          value={settings.sourceLanguage}
          onChange={(value) => onChange({ sourceLanguage: value as DubLanguageCode })}
          options={[
            { value: "auto", label: "Detect it" },
            ...DUB_SOURCE_LANGUAGES.filter((l) => l.code !== "auto").map((l) => ({ value: l.code as string, label: l.label })),
          ]}
        />
      </div>
    </div>
  );
}

/** Every language with its own name and ours. Type to find one; Enter takes the first, Escape closes. */
function LanguageList({
  label,
  options,
  current,
  onPick,
  onClose,
}: {
  label: string;
  options: Target[];
  current?: string;
  onPick: (code: DubTargetLanguageCode) => void;
  onClose: () => void;
}) {
  const [words, setWords] = useState("");
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // On a phone the keyboard would cover the list, so it waits for a touch.
    if (window.matchMedia("(hover: hover)").matches) field.current?.focus({ preventScroll: true });
  }, []);
  const found = useMemo(() => {
    const plain = (text: string) => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const ask = plain(words.trim());
    return ask ? options.filter((l) => plain(`${l.label} ${l.nativeName}`).includes(ask)) : options;
  }, [options, words]);

  return (
    <div
      className="fb-unfold"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
    >
      <label className="app-search say-find">
        <input
          ref={field}
          value={words}
          onChange={(event) => setWords(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && found[0]) onPick(found[0].code);
          }}
          placeholder="Find a language"
          aria-label="Find a language"
          className="fb-bare"
        />
        {words ? (
          <button type="button" onClick={() => setWords("")} aria-label="Clear the search">
            <X size={16} aria-hidden />
          </button>
        ) : null}
      </label>
      {found.length === 0 ? (
        <p role="status" className="px-2 py-5 text-[14.5px] text-muted">
          No language by that name.
        </p>
      ) : (
        <ul aria-label={label} className="dub-list mt-2">
          {found.map((lang) => (
            <li key={lang.code}>
              <button type="button" aria-label={lang.label} aria-current={lang.code === current || undefined} onClick={() => onPick(lang.code)}>
                <b lang={lang.code}>{lang.nativeName}</b>
                {lang.nativeName === lang.label ? null : <span>{lang.label}</span>}
                {lang.code === current ? <Check size={16} strokeWidth={2.6} aria-hidden className="shrink-0" /> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
