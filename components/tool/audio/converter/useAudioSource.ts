"use client";

/**
 * The free audio tools' file intake. Like the paid tools' useAudioFile, but with no size or length
 * cap and without decoding the whole file into memory: the preview plays the original file, the
 * waveform fills in while a worker reads the file, and the measurements it returns drive the runs.
 */

import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { ONE_FILE_NOTE, useFileIntake } from "@/components/tool/studio/useFileIntake";
import type { AudioItem } from "@/components/tool/audio/useAudioFile";
import {
  AudioCancelled,
  AudioEngine,
  failureMessage,
  sweepOldResults,
  probeDuration,
  type AudioAnalysis,
} from "./local-engine";

export type SourceItem = AudioItem & {
  analysis: AudioAnalysis | null;
  /** 0–1 while the file is being read. */
  progress: number;
  /** What the reading is doing now: "Getting the audio engine" or "Reading audio". */
  stage: string;
  /** Why the file could not be read, in plain words. */
  problem: string | null;
};

const AUDIO_TYPES = ["audio/mpeg", "audio/mp3", "audio/wav", "audio/x-wav", "audio/wave", "audio/mp4", "audio/x-m4a", "audio/m4a", "audio/ogg"];
const AUDIO_EXTENSION = /\.(mp3|wav|m4a|ogg)$/i;

function isAudioFile(file: File) {
  return AUDIO_TYPES.includes(file.type) || AUDIO_EXTENSION.test(file.name);
}

/** What the run button says while a new file is being read. */
export function readingLabel(stage: string | undefined): string {
  if (stage === "Getting the audio engine") return "Getting audio engine";
  if (stage === "Starting the audio engine") return "Starting audio engine";
  return "Reading audio";
}

export function useAudioSource() {
  const [item, setItem] = useState<SourceItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRef = useRef<SourceItem | null>(null);
  const idRef = useRef(0);
  const engineRef = useRef<AudioEngine | null>(null);

  const engine = useCallback(() => {
    if (!engineRef.current) engineRef.current = new AudioEngine();
    return engineRef.current;
  }, []);

  useEffect(() => {
    itemRef.current = item;
  }, [item]);

  useEffect(() => {
    // Clears results earlier visits left in the browser's private storage.
    void sweepOldResults();
    return () => {
      engineRef.current?.dispose();
      if (itemRef.current) URL.revokeObjectURL(itemRef.current.url);
    };
  }, []);

  const update = useCallback((id: string, patch: Partial<SourceItem>) => {
    setItem((current) => (current?.id === id ? { ...current, ...patch } : current));
  }, []);

  const clear = useCallback(() => {
    engineRef.current?.cancel();
    if (itemRef.current) URL.revokeObjectURL(itemRef.current.url);
    itemRef.current = null;
    setItem(null);
    setError(null);
  }, []);

  const accept = useCallback(
    (fileList: FileList | null) => {
      const files = Array.from(fileList ?? []);
      const file = files.find(isAudioFile) ?? files[0];
      if (!file) return;
      if (!isAudioFile(file)) {
        setError("Choose an MP3, WAV, M4A or OGG audio file.");
        return;
      }

      // A new file stops whatever the last one was doing.
      engine().cancel();
      if (itemRef.current) URL.revokeObjectURL(itemRef.current.url);
      idRef.current += 1;
      const id = `audio-${idRef.current}`;
      const url = URL.createObjectURL(file);
      const fresh: SourceItem = {
        id,
        file,
        url,
        name: file.name,
        size: file.size,
        duration: 0,
        sampleRate: 0,
        channels: 0,
        peaks: [],
        channelPeaks: [[]],
        decoding: true,
        analysis: null,
        progress: 0,
        stage: "Reading audio",
        problem: null,
      };
      itemRef.current = fresh;
      setError(files.length > 1 ? ONE_FILE_NOTE : null);
      setItem(fresh);

      void (async () => {
        const seconds = await probeDuration(url);
        if (itemRef.current?.id !== id) return;
        if (seconds > 0) update(id, { duration: seconds });
        try {
          const analysis = await engine().analyze(file, {
            estimatedSeconds: seconds,
            onProgress: (progress, stage) => update(id, { progress, stage }),
            onPeaks: (peaks) => update(id, { peaks, channelPeaks: [peaks] }),
          });
          update(id, {
            analysis,
            decoding: false,
            progress: 1,
            duration: analysis.duration || seconds,
            // The browser's own decoder changes the rate and does not say what the file had.
            sampleRate: analysis.codec ? analysis.sampleRate : 0,
            channels: analysis.channels,
            peaks: analysis.peaks,
            channelPeaks: [analysis.peaks],
          });
        } catch (failure) {
          if (failure instanceof AudioCancelled || itemRef.current?.id !== id) return;
          update(id, { decoding: false, problem: failureMessage(failure, "read") });
        }
      })();
    },
    [engine, update],
  );

  useFileIntake(accept, setDragging);

  function onPick(event: ChangeEvent<HTMLInputElement>) {
    accept(event.target.files);
    event.target.value = "";
  }

  function openPicker() {
    inputRef.current?.click();
  }

  function onDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(true);
  }

  function onDragLeave(event: DragEvent<HTMLDivElement>) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    accept(event.dataTransfer.files);
  }

  return {
    item,
    error,
    setError,
    dragging,
    inputRef,
    accept,
    openPicker,
    onPick,
    onDragOver,
    onDragLeave,
    onDrop,
    clear,
    engine,
  };
}
