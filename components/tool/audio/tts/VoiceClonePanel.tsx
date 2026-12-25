"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Loader2, Mic, Square, Trash2, X } from "lucide-react";
import { AudioPlayer } from "@/components/tool/audio/AudioPlayer";
import type { SavedCustomVoice } from "./model";
import {
  MAX_CLONE_SECONDS,
  loadSavedClonedVoices,
  normalizeReferenceAudio,
} from "./voice-clone-utils";
import "./say.css";

export type VoiceClonePanelProps = {
  open: boolean;
  customVoices: SavedCustomVoice[];
  activeVoiceId: string | null;
  onSelectVoice: (voice: SavedCustomVoice) => void;
  onSaveVoice: (voice: SavedCustomVoice) => void;
  onDeleteVoice: (id: string) => void;
  onClose: () => void;
  /** Hide the built-in saved voices list when the parent already renders one. */
  showSavedList?: boolean;
};

function cleanFilenameToVoiceName(filename: string): string {
  const stem = filename.replace(/\.[^/.]+$/, "").replace(/[_-]+/g, " ").trim();
  if (!stem) return "Uploaded voice";
  return stem.slice(0, 32);
}

export function VoiceClonePanel({
  open,
  customVoices,
  activeVoiceId,
  onSelectVoice,
  onSaveVoice,
  onDeleteVoice,
  onClose,
  showSavedList = true,
}: VoiceClonePanelProps) {
  const panelRef = useRef<HTMLElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);

  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [voiceName, setVoiceName] = useState("");
  const [transcript, setTranscript] = useState("");
  const [draftAudioBase64, setDraftAudioBase64] = useState<string | null>(null);
  const [draftDurationSeconds, setDraftDurationSeconds] = useState<number | undefined>(undefined);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const nameId = useId();
  const transcriptId = useId();

  const stopTracksAndTimer = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
  };

  // The panel opens under the button, often past the end of the rail.
  useEffect(() => {
    if (open) panelRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [open]);

  useEffect(() => {
    return () => {
      stopTracksAndTimer();
    };
  }, []);

  useEffect(() => {
    return () => {
      if (previewUrl && previewUrl.startsWith("blob:")) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  if (!open) return null;

  const resetDraft = () => {
    setDraftAudioBase64(null);
    setDraftDurationSeconds(undefined);
    setPreviewUrl(null);
    setVoiceName("");
    setTranscript("");
    setError(null);
  };

  const ingestAudioBlob = async (blob: Blob, suggestedName: string) => {
    setProcessing(true);
    setError(null);
    try {
      const normalized = await normalizeReferenceAudio(blob, MAX_CLONE_SECONDS);
      setDraftAudioBase64(normalized.audioBase64);
      setDraftDurationSeconds(normalized.durationSeconds);
      setPreviewUrl(normalized.previewUrl);
      setVoiceName((prev) => (prev.trim() ? prev : suggestedName));
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not read this audio clip. Try a clean WAV, MP3, or M4A file.",
      );
    } finally {
      setProcessing(false);
    }
  };

  const stopRecording = () => {
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      recorderRef.current.stop();
    }
    setRecording(false);
    stopTracksAndTimer();
  };

  const startRecording = async () => {
    setError(null);
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function" ||
      typeof MediaRecorder === "undefined"
    ) {
      setError("Microphone recording is unavailable in this browser. Upload an audio file instead.");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];

      const preferredTypes = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"];
      const mimeType = preferredTypes.find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        stopTracksAndTimer();
        setRecording(false);
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
        chunksRef.current = [];
        if (blob.size < 256) {
          setError("Recording was empty. Please speak clearly for a few seconds.");
          return;
        }
        const nextIndex = loadSavedClonedVoices().length + 1;
        void ingestAudioBlob(blob, `My Voice ${nextIndex}`);
      };

      recorder.onerror = () => {
        stopTracksAndTimer();
        setRecording(false);
        setError("Microphone recording failed. Try uploading a WAV or MP3 clip instead.");
      };

      setRecordSeconds(0);
      setRecording(true);
      recorder.start(250);

      const startedAt = Date.now();
      timerRef.current = window.setInterval(() => {
        const elapsed = Math.floor((Date.now() - startedAt) / 1000);
        setRecordSeconds(elapsed);
        if (elapsed >= MAX_CLONE_SECONDS) {
          stopRecording();
        }
      }, 250);
    } catch (err) {
      stopTracksAndTimer();
      setRecording(false);
      setError(
        err instanceof Error && err.name === "NotAllowedError"
          ? "Microphone permission was denied. Allow mic access or upload an audio file."
          : "Could not access your microphone. Upload an audio file instead.",
      );
    }
  };

  const handleFilePicked = (file: File | undefined | null) => {
    if (!file) return;
    // Phones call a recording video/webm or video/mp4 at times, and some files come without a type.
    if (/^(image|text|application)\//.test(file.type) && !/ogg/.test(file.type)) {
      setError("This is not a recording. Choose a WAV, MP3 or M4A file.");
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setError("Audio file must be under 15 MB.");
      return;
    }
    void ingestAudioBlob(file, cleanFilenameToVoiceName(file.name));
  };

  const handleSave = () => {
    if (!draftAudioBase64) return;
    const cleanName = voiceName.trim() || `Custom Voice ${customVoices.length + 1}`;
    const durationSec = draftDurationSeconds;
    const saved: SavedCustomVoice = {
      id: `clone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName.slice(0, 40),
      audioBase64: draftAudioBase64,
      text: transcript.trim(),
      durationSeconds: durationSec,
      durationLabel: durationSec ? `${durationSec.toFixed(1)}s` : undefined,
      createdAt: Date.now(),
    };
    resetDraft();
    onSaveVoice(saved);
  };

  const ring = recording ? Math.min(1, recordSeconds / MAX_CLONE_SECONDS) : 0;

  return (
    <section
      ref={panelRef}
      aria-label="Voice cloning"
      data-room="audio"
      data-over={dragActive || undefined}
      className="say-clone snd-room in-room !m-0 !mt-2 !min-h-0 !overflow-visible scroll-mb-[150px] scroll-mt-[76px] lg:scroll-mb-4 lg:scroll-mt-4"
    >
      <div className="flex items-start justify-between gap-2">
        <h3 className="app-h3 pt-2">{draftAudioBase64 ? "Your sample" : "Clone a voice"}</h3>
        <button
          type="button"
          aria-label="Close voice cloner"
          title="Close"
          data-slot="cloner-close"
          className="snd-key -mr-1.5 -mt-1"
          onClick={() => {
            if (recording) stopRecording();
            onClose();
          }}
        >
          <X size={18} aria-hidden />
        </button>
      </div>

      {/* Saved voices, only when the parent does not already list them */}
      {showSavedList && customVoices.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {customVoices.map((entry) => (
            <span key={entry.id} className="inline-flex items-center">
              <button
                type="button"
                aria-pressed={activeVoiceId === entry.id}
                onClick={() => onSelectVoice(entry)}
                className={`snd-key is-pill ${activeVoiceId === entry.id ? "is-on" : ""}`}
              >
                {entry.name}
              </button>
              <button type="button" aria-label={`Delete ${entry.name}`} onClick={() => onDeleteVoice(entry.id)} className="snd-key">
                <Trash2 size={15} aria-hidden />
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {/* Record, or bring a file */}
      {!draftAudioBase64 ? (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            handleFilePicked(e.dataTransfer.files?.[0]);
          }}
          className="text-center"
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".wav,.mp3,.m4a,.ogg,.webm,audio/*"
            aria-label="Upload a voice sample"
            tabIndex={-1}
            className="sr-only"
            onChange={(e) => {
              handleFilePicked(e.target.files?.[0]);
              e.target.value = "";
            }}
          />

          <button
            type="button"
            disabled={processing}
            onClick={recording ? stopRecording : startRecording}
            aria-label={recording ? `Stop recording, ${recordSeconds} seconds` : "Record"}
            className="say-mic"
          >
            <svg aria-hidden viewBox="0 0 100 100" fill="none" strokeWidth="4" strokeLinecap="round">
              {recording ? (
                <circle cx="50" cy="50" r="47" pathLength={1} stroke="currentColor" strokeDasharray={`${Math.max(0.01, ring)} 1`} />
              ) : null}
            </svg>
            {processing ? (
              <Loader2 size={28} className="animate-spin" aria-hidden />
            ) : recording ? (
              <Square size={24} className="fill-current" aria-hidden />
            ) : (
              <Mic size={32} strokeWidth={1.8} aria-hidden />
            )}
          </button>

          <p role="status" className="min-h-[52px]">
            {recording ? (
              <span className="app-big !text-[40px]">{recordSeconds} s</span>
            ) : (
              <>
                <span className="block text-[16px] font-medium">{processing ? "Listening to your sample…" : "Press and talk"}</span>
                <span className="snd-soft block text-[14px]">5 to {MAX_CLONE_SECONDS} seconds of clear speech</span>
              </>
            )}
          </p>

          <button
            type="button"
            disabled={recording || processing}
            onClick={() => fileInputRef.current?.click()}
            title="WAV, MP3 or M4A, up to 15 MB. You can drop a file here too."
            className="snd-key is-pill mt-3 w-full"
          >
            Upload a recording
          </button>
        </div>
      ) : null}

      {/* The sample: hear it, name it, keep it */}
      {draftAudioBase64 ? (
        <div className="mt-2 space-y-2.5">
          {previewUrl ? (
            <AudioPlayer
              src={previewUrl}
              duration={draftDurationSeconds ?? 1}
              peaks={[]}
              fileName="Voice sample"
              compact
              flush
              className="!-mx-1.5 !px-0"
            />
          ) : null}

          <label htmlFor={nameId} className="sr-only">
            Voice name
          </label>
          <input
            id={nameId}
            type="text"
            value={voiceName}
            onChange={(e) => setVoiceName(e.target.value)}
            maxLength={40}
            placeholder="Whose voice is it?"
            className="fb-bare say-field"
          />

          <label htmlFor={transcriptId} className="sr-only">
            What the sample says (optional)
          </label>
          <input
            id={transcriptId}
            type="text"
            value={transcript}
            onChange={(e) => setTranscript(e.target.value)}
            maxLength={500}
            placeholder="The words in it, for a closer match"
            className="fb-bare say-field"
          />

          <button type="button" onClick={handleSave} className="snd-key is-pill is-on !mt-4 w-full">
            Save and use
          </button>
          <button type="button" onClick={resetDraft} className="snd-key w-full">
            Take another one
          </button>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="mt-3 text-[14.5px] leading-[1.45] text-[#ffb59b]">
          {error}
        </p>
      ) : null}
    </section>
  );
}
