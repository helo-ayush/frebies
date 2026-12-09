"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2, Mic, RotateCcw, X } from "lucide-react";
import { formatTime } from "@/components/tool/audio/format";
import { Note, ToolIcon } from "@/components/tool/kit";
import { buttonClasses } from "@/components/ui/Button";
import { getDubLanguageLabel, type DubJobSnapshot } from "@/lib/video/dub-types";
import { apiFetch } from "@/lib/worker/client";

const MAX_EDITS = 60;

/**
 * Lets the user change the words of single lines of a finished dub. Only the changed lines are
 * voiced again (in the same voice, with the same delivery) and put back in place in the audio.
 */
export function DubLineEditor({
  job,
  onClose,
  onStarted,
}: {
  job: DubJobSnapshot;
  onClose: () => void;
  onStarted: (job: DubJobSnapshot) => void;
}) {
  const lines = useMemo(
    () => [...job.segments].sort((a, b) => a.alignedStartSec - b.alignedStartSec),
    [job.segments],
  );
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !sending) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, sending]);

  const changed = lines.filter((seg) => {
    const draft = drafts[seg.id];
    return draft !== undefined && draft.replace(/\s+/g, " ").trim() !== seg.translatedText.trim() && draft.trim() !== "";
  });
  const tooMany = changed.length > MAX_EDITS;

  async function handleVoice() {
    if (changed.length === 0 || tooMany) return;
    setSending(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/video/dub/jobs/${encodeURIComponent(job.id)}/lines`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          edits: changed.map((seg) => ({ id: seg.id, translatedText: drafts[seg.id].replace(/\s+/g, " ").trim() })),
        }),
      });
      const data = (await res.json().catch(() => null)) as { job?: DubJobSnapshot; error?: string } | null;
      if (!res.ok || !data?.job) throw new Error(data?.error || "Could not voice the changed lines.");
      onStarted(data.job);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not voice the changed lines.");
    } finally {
      setSending(false);
    }
  }

  const language = getDubLanguageLabel(job.targetLanguage);

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-ink/60 p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="line-editor-title"
    >
      <div className="relative flex max-h-[92dvh] w-full max-w-[880px] flex-col overflow-hidden bg-panel shadow-pop">
        <div className="flex items-stretch justify-between bg-ink text-white">
          <div className="min-w-0 px-5 py-4 sm:px-6">
            <h3 id="line-editor-title" className="fb-wide text-[clamp(18px,2.2vw,24px)]">
              Edit the {language} lines
            </h3>
            <p className="fb-num mt-2 truncate text-[13.5px] text-white/60">
              {job.sourceVideoName} · {lines.length} lines · only the lines you change are voiced again
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={sending}
            aria-label="Close line editor"
            data-slot="dialog-close"
            className="grid w-[60px] shrink-0 place-items-center border-l border-white/15 transition-colors hover:bg-white hover:text-ink"
          >
            <X size={19} aria-hidden />
          </button>
        </div>

        <div className="studio-main overflow-y-auto">
          <p className="border-b border-line px-5 py-3 text-[13.5px] text-muted sm:px-6">
            Words in [brackets] set how a line is said. A much longer line is spoken a little faster to fit its place.
          </p>
          <ol aria-label="Lines" className="divide-y divide-line">
            {lines.map((seg) => {
              const value = drafts[seg.id] ?? seg.translatedText;
              const isChanged = changed.some((c) => c.id === seg.id);
              return (
                <li key={seg.id} className={`grid gap-2 px-5 py-3 sm:grid-cols-[88px_1fr] sm:px-6 ${isChanged ? "bg-accent-soft/40" : ""}`}>
                  <div className="fb-num flex items-start gap-1 pt-1 text-[12.5px] text-muted sm:flex-col">
                    <span>{formatTime(seg.alignedStartSec, false)}</span>
                    {seg.speakerLabel ? <span className="truncate">{seg.speakerLabel}</span> : null}
                  </div>
                  <div className="min-w-0 space-y-1.5">
                    <p className="text-[13px] text-muted" lang="und">
                      {seg.sourceText}
                    </p>
                    <div className="flex items-start gap-1.5">
                      <textarea
                        value={value}
                        onChange={(e) => setDrafts((cur) => ({ ...cur, [seg.id]: e.target.value }))}
                        rows={Math.min(5, Math.max(2, Math.ceil(value.length / 80)))}
                        maxLength={600}
                        disabled={sending}
                        aria-label={`${language} line at ${formatTime(seg.alignedStartSec, false)}`}
                        className={`w-full resize-y border bg-white px-3 py-2 text-[14.5px] leading-snug outline-none transition-colors focus:border-ink ${
                          isChanged ? "border-accent" : "border-line-strong"
                        }`}
                      />
                      {drafts[seg.id] !== undefined && drafts[seg.id] !== seg.translatedText ? (
                        <ToolIcon
                          label="Undo the change to this line"
                          onClick={() =>
                            setDrafts((cur) => {
                              const next = { ...cur };
                              delete next[seg.id];
                              return next;
                            })
                          }
                        >
                          <RotateCcw size={15} aria-hidden />
                        </ToolIcon>
                      ) : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-4 sm:px-6">
          <div className="min-w-0 flex-1">
            {error ? (
              <Note tone="error">{error}</Note>
            ) : tooMany ? (
              <Note tone="warn">Change up to {MAX_EDITS} lines at a time.</Note>
            ) : (
              <p className="text-[13.5px] text-muted">
                {changed.length === 0
                  ? "Change the words of any line, then voice it."
                  : `${changed.length} line${changed.length > 1 ? "s" : ""} changed. The rest of the dub stays as it is.`}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2 max-sm:w-full max-sm:[&>*]:flex-1">
            <button type="button" onClick={onClose} disabled={sending} className={buttonClasses("secondary", "lg")}>
              Close
            </button>
            <button
              type="button"
              onClick={() => void handleVoice()}
              disabled={changed.length === 0 || tooMany || sending}
              aria-busy={sending || undefined}
              className={buttonClasses("accent", "lg")}
            >
              {sending ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Mic size={15} aria-hidden />}
              {changed.length > 1 ? `Voice ${changed.length} lines` : "Voice the line"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
