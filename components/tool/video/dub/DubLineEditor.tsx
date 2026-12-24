"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2, Mic, RotateCcw, X } from "lucide-react";
import {
  CreditShortNotice,
  RunCost,
  ceilingFor,
  creditWord,
  priceAskFor,
  priceAskText,
  useRunCredits,
} from "@/components/billing/RunCredits";
import { CREDITS_LIVE } from "@/lib/site/business";
import { VoiceFace } from "@/components/tool/audio/SoundStage";
import { formatTime } from "@/components/tool/audio/format";
import { Note, ToolIcon } from "@/components/tool/kit";
import { buttonClasses } from "@/components/ui/Button";
import { DUB_REVOICE_FREE_CHARS, dubRevoiceCost } from "@/lib/billing/prices";
import { getDubLanguageLabel, type DubJobSnapshot } from "@/lib/video/dub-types";
import { apiFetch, newIdempotencyKey } from "@/lib/worker/client";
import { creditShortfall, errorText, isAuthRequired, readWorkerJson, type CreditShortfall } from "@/lib/worker/errors";
import { dubRevoiceRequest } from "@/lib/worker/paid-requests";

const MAX_EDITS = 60;

/**
 * Lets the user change the words of single lines of a finished dub. Only the changed lines are
 * voiced again (in the same voice, with the same delivery) and put back in place in the audio.
 */
export function DubLineEditor({
  job,
  onClose,
  onStarted,
  onAuthRequired,
  onShortfall,
}: {
  job: DubJobSnapshot;
  onClose: () => void;
  onStarted: (job: DubJobSnapshot) => void;
  /** The sign-in ran out: open the sign-in gate. */
  onAuthRequired?: () => void;
  /** The worker said 402: show both numbers (the studio's gate). Nothing is sent again by itself. */
  onShortfall?: (short: CreditShortfall) => void;
}) {
  const lines = useMemo(
    () => [...job.segments].sort((a, b) => a.alignedStartSec - b.alignedStartSec),
    [job.segments],
  );
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * The server priced these changes above what this editor showed (409): its price, for exactly these edits.
   * Nothing is voiced until "Voice … · N credits" is pressed; any change to the lines drops it.
   */
  const [priceAsk, setPriceAsk] = useState<{ required: number; shown: number; reason?: string; key: string } | null>(null);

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
  /**
   * This re-voice is revision number `job.revision` of the dub, priced by the new text it voices, as the worker
   * counts it (every changed line, spaces folded, at most 600 characters a line): the first few are free up to
   * DUB_REVOICE_FREE_CHARS characters, then the Text to Speech rate (lib/billing/prices.ts).
   */
  const revisionIndex = Math.max(0, Math.floor(job.revision ?? 0));
  const characters = changed.reduce(
    (n, seg) => n + drafts[seg.id].replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 600).length,
    0,
  );
  const voiceCost = dubRevoiceCost({ revisionIndex, characters });
  let freeLeft = 0;
  while (freeLeft < 50 && dubRevoiceCost({ revisionIndex: revisionIndex + freeLeft }) === 0) freeLeft += 1;
  const edits = changed.map((seg) => ({ id: seg.id, translatedText: drafts[seg.id].replace(/\s+/g, " ").trim() }));
  const editsKey = JSON.stringify([revisionIndex, edits]);
  const ask = priceAsk && priceAsk.key === editsKey ? priceAsk : null;
  /** The price on the button: the server's, once it asked for more and the lines are the same. */
  const shownCost = ask ? ask.required : voiceCost;
  const voiceCredits = useRunCredits(shownCost > 0 ? shownCost : null);

  /**
   * Voices the changed lines. The ceiling is the price shown ("free" sends 0), or `confirmed`, the server's
   * price the person said yes to.
   */
  async function handleVoice(confirmed?: number) {
    if (changed.length === 0 || tooMany) return;
    setSending(true);
    setError(null);
    const ceiling = confirmed ?? ceilingFor(voiceCost);
    try {
      const request = dubRevoiceRequest(job.id, edits, { maxCredits: ceiling, idempotencyKey: newIdempotencyKey() });
      const res = await apiFetch(request.path, request.init);
      const data = await readWorkerJson<{ job?: DubJobSnapshot }>(res);
      if (!data.job) throw new Error("Could not voice the changed lines.");
      onStarted(data.job);
      onClose();
    } catch (err) {
      const asked = priceAskFor(err, ceiling, () => {}, "The server counted your changes");
      if (asked) {
        // Kept open with the lines as they are; they are voiced only from the button, at this price.
        setPriceAsk({ required: asked.required, shown: asked.shown, reason: asked.reason, key: editsKey });
        return;
      }
      const short = creditShortfall(err);
      if (short && onShortfall) {
        onShortfall(short);
        onClose();
      } else if (isAuthRequired(err) && onAuthRequired) onAuthRequired();
      else setError(errorText(err, "Could not voice the changed lines."));
    } finally {
      setSending(false);
    }
  }

  const language = getDubLanguageLabel(job.targetLanguage);

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="line-editor-title"
    >
      <div className="relative flex max-h-[92dvh] w-full max-w-[880px] flex-col overflow-hidden rounded-2xl bg-panel text-ink shadow-pop">
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4 sm:px-6">
          <div className="min-w-0">
            <h3 id="line-editor-title" className="text-[17px] font-semibold tracking-[-0.01em]">
              Edit the {language} lines
            </h3>
            <p className="fb-num mt-1 truncate text-[13px] text-muted">
              {job.sourceVideoName} · {lines.length} lines
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={sending}
            aria-label="Close line editor"
            data-slot="dialog-close"
            className="-mr-2 grid h-10 w-10 shrink-0 place-items-center rounded-md text-muted transition-colors hover:bg-hover hover:text-ink"
          >
            <X size={19} aria-hidden />
          </button>
        </div>

        <div className="studio-main overflow-y-auto">
          <p className="px-5 pb-2 pt-4 text-[13px] leading-normal text-muted sm:px-6">
            Only the lines you change are voiced again. Words in [brackets] set how a line is said.
          </p>
          <ol aria-label="Lines" className="pb-3">
            {lines.map((seg) => {
              const value = drafts[seg.id] ?? seg.translatedText;
              const isChanged = changed.some((c) => c.id === seg.id);
              return (
                <li key={seg.id} className={`grid gap-x-3 gap-y-1 px-5 py-3 sm:grid-cols-[104px_1fr] sm:px-6 ${isChanged ? "bg-hover" : ""}`}>
                  <div className="fb-num flex items-start gap-2 text-[13px] text-muted sm:flex-col sm:gap-0.5">
                    <span>{formatTime(seg.alignedStartSec, false)}</span>
                    {seg.speakerLabel ? (
                      <span className="flex min-w-0 max-w-full items-center gap-1.5 text-[12.5px]">
                        <VoiceFace name={seg.speakerLabel} className="h-[18px] w-[18px] text-[10px]">
                          {/\d+/.exec(seg.speakerLabel)?.[0]}
                        </VoiceFace>
                        <span className="truncate">{seg.speakerLabel}</span>
                      </span>
                    ) : null}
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
                        className={`w-full resize-y rounded-md border bg-raised px-3 py-2 text-[14px] leading-normal outline-none transition-colors focus:border-ink focus-visible:!outline-none max-sm:text-[16px] ${
                          isChanged ? "border-ink" : "border-line-strong"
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
            ) : ask && !tooMany ? (
              <Note tone="warn">
                {priceAskText(ask)} Nothing was charged. Voice {changed.length > 1 ? "them" : "it"}?
              </Note>
            ) : tooMany ? (
              <Note tone="warn">Change up to {MAX_EDITS} lines at a time.</Note>
            ) : voiceCredits.notice ? (
              <CreditShortNotice cost={voiceCost} />
            ) : (
              <p className="text-[13px] text-muted">
                {changed.length === 0
                  ? "Change the words of any line, then voice it."
                  : `${changed.length} line${changed.length > 1 ? "s" : ""} changed. The rest of the dub stays as it is.`}
                <span className="mt-0.5 block text-faint">
                  {!CREDITS_LIVE ? (
                    "Voicing changes is free for now."
                  ) : voiceCost === 0 ? (
                    `Voicing changes is free for this dub (${freeLeft} free ${freeLeft === 1 ? "time" : "times"} left, up to ${DUB_REVOICE_FREE_CHARS.toLocaleString("en-IN")} characters each).`
                  ) : (
                    <>
                      Voicing these changes costs <RunCost cost={voiceCost} />
                    </>
                  )}
                </span>
              </p>
            )}
          </div>
          <div className="flex items-center gap-2 max-sm:w-full max-sm:[&>*]:flex-1">
            <button type="button" onClick={onClose} disabled={sending} className={buttonClasses("secondary", "lg")}>
              Close
            </button>
            <button
              type="button"
              onClick={() => void handleVoice(ask ? ask.required : undefined)}
              disabled={changed.length === 0 || tooMany || sending || voiceCredits.blocked}
              aria-busy={sending || undefined}
              className={buttonClasses("accent", "lg")}
            >
              {sending ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Mic size={15} aria-hidden />}
              {voiceCredits.blockLabel ??
                `${changed.length > 1 ? `Voice ${changed.length} lines` : "Voice the line"}${
                  ask ? ` · ${creditWord(ask.required)}` : ""
                }`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
