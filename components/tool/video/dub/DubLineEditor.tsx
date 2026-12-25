"use client";

import { useMemo, useState } from "react";
import { Loader2, Mic, RotateCcw } from "lucide-react";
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
import { Note } from "@/components/tool/kit";
import { DUB_REVOICE_FREE_CHARS, dubRevoiceCost } from "@/lib/billing/prices";
import { getDubLanguageLabel, type DubJobSnapshot } from "@/lib/video/dub-types";
import { apiFetch, newIdempotencyKey } from "@/lib/worker/client";
import { creditShortfall, errorText, isAuthRequired, readWorkerJson, type CreditShortfall } from "@/lib/worker/errors";
import { dubRevoiceRequest } from "@/lib/worker/paid-requests";
import { DubSheet } from "./DubSheet";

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
    <DubSheet
      titleId="line-editor-title"
      title={`Change the ${language} lines`}
      facts={`${job.sourceVideoName}, ${lines.length} ${lines.length === 1 ? "line" : "lines"}`}
      closeLabel="Close line editor"
      busy={sending}
      onClose={onClose}
      width={880}
      end={
        <div className="dub-sheet-end">
          <div className="min-w-0 flex-1 basis-[260px]">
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
              <p className="text-[14.5px] leading-[1.45] text-muted">
                {changed.length === 0 ? "Only the lines you change are voiced again. " : null}
                {!CREDITS_LIVE ? (
                  "Voicing changes is free for now."
                ) : voiceCost === 0 ? (
                  `Free for this dub, ${freeLeft} more ${freeLeft === 1 ? "time" : "times"}, up to ${DUB_REVOICE_FREE_CHARS.toLocaleString("en-IN")} characters each.`
                ) : (
                  <>
                    Voicing these changes costs <RunCost cost={voiceCost} />
                  </>
                )}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => void handleVoice(ask ? ask.required : undefined)}
            disabled={changed.length === 0 || tooMany || sending || voiceCredits.blocked}
            aria-busy={sending || undefined}
            className="dub-go"
          >
            {sending ? <Loader2 size={18} className="animate-spin" aria-hidden /> : <Mic size={18} aria-hidden />}
            {voiceCredits.blockLabel ??
              `${changed.length > 1 ? `Voice ${changed.length} lines` : "Voice the line"}${ask ? `, ${creditWord(ask.required)}` : ""}`}
          </button>
        </div>
      }
    >
      <ol aria-label="Lines" className="-mx-5 max-sm:-mx-3">
        {lines.map((seg) => {
          const value = drafts[seg.id] ?? seg.translatedText;
          const isChanged = changed.some((c) => c.id === seg.id);
          const touched = drafts[seg.id] !== undefined && drafts[seg.id] !== seg.translatedText;
          return (
            <li key={seg.id} data-now={isChanged || undefined} className="dub-line">
              <VoiceFace name={seg.speakerLabel || "Speaker 1"} className="h-11 w-11 text-[16px]">
                {/\d+/.exec(seg.speakerLabel ?? "")?.[0]}
              </VoiceFace>
              <div className="min-w-0">
                <p className="dub-when fb-num">
                  {seg.speakerLabel ? <b>{seg.speakerLabel}</b> : null}
                  <span>{formatTime(seg.alignedStartSec, false)}</span>
                </p>
                <textarea
                  value={value}
                  dir="auto"
                  lang={job.targetLanguage}
                  onChange={(e) => setDrafts((cur) => ({ ...cur, [seg.id]: e.target.value }))}
                  rows={1}
                  maxLength={600}
                  disabled={sending}
                  aria-label={`${language} line at ${formatTime(seg.alignedStartSec, false)}`}
                  className="fb-bare dub-write"
                />
                <p className="px-3 pt-0.5 text-[15.5px] leading-[1.45] text-muted" lang="und" dir="auto">
                  {seg.sourceText}
                </p>
              </div>
              <button
                type="button"
                aria-label="Undo the change to this line"
                title="Undo the change to this line"
                disabled={!touched || sending}
                onClick={() =>
                  setDrafts((cur) => {
                    const next = { ...cur };
                    delete next[seg.id];
                    return next;
                  })
                }
                className={`dub-off ${touched ? "" : "invisible"}`}
              >
                <RotateCcw size={17} aria-hidden />
              </button>
            </li>
          );
        })}
      </ol>
      <p className="mt-3 px-1 text-[14px] text-muted">Words in [brackets] set how a line is said.</p>
    </DubSheet>
  );
}
