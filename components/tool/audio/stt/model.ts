import { sttCost } from "@/lib/billing/prices";

export type SttLanguage = "auto" | "en" | "hi" | "es" | "fr";
export type SttModel = "fast" | "balanced" | "precise";
export type SttFormat = "txt" | "srt" | "vtt";

export type SttSettings = {
  language: SttLanguage;
  model: SttModel;
  timestamps: boolean;
  speakers: boolean;
  punctuation: boolean;
  format: SttFormat;
};

export const DEFAULT_STT_SETTINGS: SttSettings = {
  language: "auto",
  model: "balanced",
  timestamps: true,
  speakers: true,
  punctuation: true,
  format: "srt",
};

export const STT_LANGUAGES: { value: SttLanguage; label: string }[] = [
  { value: "auto", label: "Auto-detect" },
  { value: "en", label: "English" },
  { value: "hi", label: "Hindi" },
  { value: "es", label: "Spanish" },
  { value: "fr", label: "French" },
];

export const STT_MODELS: { value: SttModel; label: string; hint: string }[] = [
  { value: "fast", label: "Fast", hint: "Quick transcripts for clear speech and short clips." },
  { value: "balanced", label: "Balanced", hint: "The right default for interviews, calls and lectures." },
  { value: "precise", label: "Precise", hint: "Slower, with the strongest accuracy on accents and noise." },
];

export const STT_FORMATS: { value: SttFormat; label: string; hint: string }[] = [
  { value: "txt", label: "TXT", hint: "Plain text, optional times" },
  { value: "srt", label: "SRT", hint: "Subtitles with timestamps" },
  { value: "vtt", label: "VTT", hint: "Web subtitles with cues" },
];

/** What a recording costs by its length (lib/billing/prices.ts: per started minute). */
export function sttCredits(duration: number): number {
  return sttCost({ durationSec: Number.isFinite(duration) && duration > 0 ? duration : 0 });
}

export type SttUtterance = {
  start: number;
  end: number;
  speaker: number;
  transcript: string;
};

export type SttResult = {
  detectedLanguage: string | null;
  duration: number;
  transcript: string;
  utterances: SttUtterance[];
};

function pad2(n: number) {
  return String(Math.floor(n)).padStart(2, "0");
}

function pad3(n: number) {
  return String(Math.floor(n)).padStart(3, "0");
}

function formatSubtitleTime(seconds: number, separator: "," | "."): string {
  const s = Math.max(0, seconds);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = Math.floor(s % 60);
  const ms = Math.round((s - Math.floor(s)) * 1000) % 1000;
  return `${pad2(hrs)}:${pad2(mins)}:${pad2(secs)}${separator}${pad3(ms)}`;
}

function formatInlineTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  return hrs > 0 ? `${pad2(hrs)}:${pad2(mins)}:${pad2(secs)}` : `${pad2(mins)}:${pad2(secs)}`;
}

export function formatSttOutput(result: SttResult, settings: SttSettings): string {
  const utterances = result.utterances;

  if (!utterances.length) {
    return result.transcript.trim();
  }

  if (settings.format === "srt") {
    return utterances
      .map((u, idx) => {
        const speakerPrefix = settings.speakers ? `Speaker ${u.speaker + 1}: ` : "";
        return `${idx + 1}\n${formatSubtitleTime(u.start, ",")} --> ${formatSubtitleTime(u.end, ",")}\n${speakerPrefix}${u.transcript}`;
      })
      .join("\n\n");
  }

  if (settings.format === "vtt") {
    const body = utterances
      .map((u) => {
        const speakerTag = settings.speakers ? `<v Speaker ${u.speaker + 1}>` : "";
        return `${formatSubtitleTime(u.start, ".")} --> ${formatSubtitleTime(u.end, ".")}\n${speakerTag}${u.transcript}`;
      })
      .join("\n\n");
    return `WEBVTT\n\n${body}`;
  }

  // TXT format
  if (!settings.timestamps && !settings.speakers) {
    return utterances.map((u) => u.transcript).join("\n\n");
  }

  return utterances
    .map((u) => {
      const time = settings.timestamps ? `[${formatInlineTime(u.start)}] ` : "";
      const speaker = settings.speakers ? `Speaker ${u.speaker + 1}: ` : "";
      return `${time}${speaker}${u.transcript}`;
    })
    .join("\n");
}
