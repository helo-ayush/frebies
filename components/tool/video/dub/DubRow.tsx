"use client";

import type { ReactNode } from "react";
import { AudioPlayer } from "@/components/tool/audio/AudioPlayer";
import { DUB_TARGET_LANGUAGES, getDubLanguageLabel, type DubJobSnapshot } from "@/lib/video/dub-types";
import { ToolText } from "@/components/tool/kit";
import { LineEditState } from "./LineEditState";
import "./dub.css";

/** The first letter of a language as it writes itself: हि, E, 日. */
export function LanguageLetter({ code, small = false }: { code: string; small?: boolean }) {
  const name = DUB_TARGET_LANGUAGES.find((l) => l.code === code)?.nativeName ?? code;
  const first = "Segmenter" in Intl ? Array.from(new Intl.Segmenter(code, { granularity: "grapheme" }).segment(name))[0]?.segment : name[0];
  return (
    <span aria-hidden lang={code} data-room="video" className={`dub-letter ${small ? "is-small" : ""}`}>
      {first ?? name[0]}
    </span>
  );
}

/** One finished dub: listen, hear it with the video, change its lines, take its subtitles. */
export function DubTake({
  job,
  onPlayWithVideo,
  onEditLines,
  subtitles,
}: {
  job: DubJobSnapshot;
  /** Only while a file is on the stage. */
  onPlayWithVideo: (() => void) | null;
  onEditLines: () => void;
  subtitles: { label: string; title: string; onTake: () => void }[];
}) {
  return (
    <>
      <AudioPlayer
        src={job.audioUrl!}
        duration={Math.max(1, job.durationSeconds)}
        peaks={job.peaks}
        fileName={job.fileName}
        compact
        flush
        quiet
        className="!-mx-1 mt-2 !px-1"
      />
      <LineEditState job={job} />
      <div className="mt-1.5 flex flex-wrap items-center gap-x-6 gap-y-2.5">
        {onPlayWithVideo || job.editable ? (
          <span className="dub-group">
            {onPlayWithVideo ? (
              <ToolText onClick={onPlayWithVideo} className="dub-pill">
                Play with the video
              </ToolText>
            ) : null}
            {job.editable ? (
              <ToolText onClick={onEditLines} disabled={job.editing} className="dub-pill">
                Edit lines
              </ToolText>
            ) : null}
          </span>
        ) : null}
        {subtitles.length > 0 ? (
          <span className="dub-group">
            <span>Subtitles</span>
            {subtitles.map((entry) => (
              <ToolText key={entry.label} title={entry.title} onClick={entry.onTake} className="dub-pill">
                {entry.label}
              </ToolText>
            ))}
          </span>
        ) : null}
      </div>
    </>
  );
}

/** The head of a row: the language's letter, what it is, and its keys. */
export function DubRowHead({
  letter,
  title,
  facts,
  factsTitle,
  badge,
  error,
  actions,
  live = false,
}: {
  letter: ReactNode;
  title: ReactNode;
  facts: string;
  factsTitle?: string;
  badge?: ReactNode;
  error?: ReactNode;
  actions?: ReactNode;
  live?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
      {letter}
      <div className="min-w-0 flex-1 basis-[180px]">
        <p className="line-clamp-2 break-words text-[17px] font-medium leading-[1.35] tracking-[-0.014em]">{title}</p>
        <p className="fb-num mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[14px] text-muted" title={factsTitle}>
          <span role={live ? "status" : undefined} className="min-w-0">
            {facts}
          </span>
          {badge}
        </p>
        {error ? <p className="mt-1 text-[14.5px] leading-[1.45] text-danger">{error}</p> : null}
      </div>
      {actions ? <div className="flex max-w-full flex-wrap items-center gap-1.5">{actions}</div> : null}
    </div>
  );
}

/** How far a dub is, as one thick bar. */
export function DubBar({ value, label, title }: { value: number; label: string; title?: string }) {
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value)} title={title} className="dub-bar mt-4">
      <span style={{ width: `${Math.max(3, Math.min(100, value))}%` }} />
    </div>
  );
}

export const languageOf = (job: DubJobSnapshot) => getDubLanguageLabel(job.targetLanguage);
