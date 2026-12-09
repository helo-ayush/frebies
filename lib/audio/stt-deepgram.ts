/**
 * Speech to text through Deepgram (POST /api/audio/stt on the media worker).
 * Moved from the Next.js route so the site can be plain files; the Deepgram key stays on the worker.
 */

export type SttResult = { status: number; body: Record<string, unknown> };

function reply(body: Record<string, unknown>, init?: { status?: number }): SttResult {
  return { status: init?.status ?? 200, body };
}

export const STT_MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB

type DeepgramWord = {
  word: string;
  punctuated_word?: string;
  start: number;
  end: number;
  speaker?: number;
};

type DeepgramUtterance = {
  start: number;
  end: number;
  speaker?: number;
  transcript: string;
};

type DeepgramResponse = {
  metadata?: {
    duration?: number;
  };
  results?: {
    channels?: Array<{
      detected_language?: string;
      alternatives?: Array<{
        transcript?: string;
        words?: DeepgramWord[];
      }>;
    }>;
    utterances?: DeepgramUtterance[];
  };
};

function buildUtterancesFromWords(words: DeepgramWord[], fallbackTranscript: string, duration: number) {
  if (!words.length) {
    return fallbackTranscript.trim()
      ? [{ start: 0, end: Math.max(1, duration), speaker: 0, transcript: fallbackTranscript.trim() }]
      : [];
  }

  const utterances: Array<{ start: number; end: number; speaker: number; transcript: string }> = [];
  let bucket: DeepgramWord[] = [];
  let currentSpeaker = words[0].speaker ?? 0;

  for (const w of words) {
    const spk = w.speaker ?? 0;
    const prev = bucket[bucket.length - 1];
    const gap = prev ? w.start - prev.end : 0;
    const shouldSplit =
      bucket.length > 0 &&
      (spk !== currentSpeaker || gap > 1.2 || bucket.length >= 16);

    if (shouldSplit) {
      utterances.push({
        start: bucket[0].start,
        end: bucket[bucket.length - 1].end,
        speaker: currentSpeaker,
        transcript: bucket.map((item) => item.punctuated_word ?? item.word).join(" "),
      });
      bucket = [];
      currentSpeaker = spk;
    }

    bucket.push(w);
  }

  if (bucket.length > 0) {
    utterances.push({
      start: bucket[0].start,
      end: bucket[bucket.length - 1].end,
      speaker: currentSpeaker,
      transcript: bucket.map((item) => item.punctuated_word ?? item.word).join(" "),
    });
  }

  return utterances;
}

async function callDeepgram(
  audioBuffer: Buffer,
  mimeType: string,
  params: URLSearchParams,
  apiKey: string,
) {
  return fetch(`https://api.deepgram.com/v1/listen?${params.toString()}`, {
    method: "POST",
    headers: {
      Authorization: `Token ${apiKey}`,
      "Content-Type": mimeType || "audio/mpeg",
    },
    body: new Uint8Array(audioBuffer),
  });
}

export async function transcribeSpeechForm(form: FormData): Promise<SttResult> {
  const apiKey = process.env.DEEPGRAM_API_KEY?.trim();
  if (!apiKey) {
    return reply({ error: "Speech-to-text is not configured on this server (missing DEEPGRAM_API_KEY)." },
      { status: 503 },
    );
  }

  try {
    const file = form.get("file");

    if (!(file instanceof File)) {
      return reply({ error: "Please attach an audio file." }, { status: 400 });
    }

    if (file.size === 0) {
      return reply({ error: "The uploaded audio file is empty." }, { status: 400 });
    }

    if (file.size > STT_MAX_UPLOAD_BYTES) {
      return reply({ error: "Audio file exceeds the 50 MB limit." },
        { status: 413 },
      );
    }

    let settings: Record<string, unknown> = {};
    const rawSettings = form.get("settings");
    if (typeof rawSettings === "string" && rawSettings.trim()) {
      try {
        settings = JSON.parse(rawSettings) as Record<string, unknown>;
      } catch {
        settings = {};
      }
    }

    const language = typeof settings.language === "string" ? settings.language : "auto";
    const modelTier = typeof settings.model === "string" ? settings.model : "balanced";
    const speakers = settings.speakers !== false;
    const punctuation = settings.punctuation !== false;

    const preferredModel = modelTier === "precise" ? "nova-3" : "nova-2";

    const buildParams = (dgModel: string) => {
      const p = new URLSearchParams({
        model: dgModel,
        smart_format: "true",
        punctuate: punctuation ? "true" : "false",
        diarize: speakers ? "true" : "false",
        utterances: "true",
      });

      if (language === "auto") {
        p.set("detect_language", "true");
      } else {
        p.set("language", language);
      }
      return p;
    };

    const audioBuffer = Buffer.from(await file.arrayBuffer());
    const mimeType = file.type || "audio/mpeg";

    let dgRes = await callDeepgram(audioBuffer, mimeType, buildParams(preferredModel), apiKey);

    // Fallback to nova-2 if nova-3 does not support the requested language/options
    if (!dgRes.ok && preferredModel !== "nova-2" && dgRes.status === 400) {
      dgRes = await callDeepgram(audioBuffer, mimeType, buildParams("nova-2"), apiKey);
    }

    if (!dgRes.ok) {
      const errBody = await dgRes.text().catch(() => "");
      let message = `Transcription failed (${dgRes.status}).`;
      try {
        const parsed = JSON.parse(errBody) as { err_msg?: string; message?: string };
        if (parsed.err_msg || parsed.message) {
          message = parsed.err_msg || parsed.message || message;
        }
      } catch {
        /* use default message */
      }
      return reply({ error: message }, { status: dgRes.status >= 500 ? 502 : 400 });
    }

    const data = (await dgRes.json()) as DeepgramResponse;
    const channel = data.results?.channels?.[0];
    const alternative = channel?.alternatives?.[0];
    const transcript = (alternative?.transcript ?? "").trim();
    const duration = data.metadata?.duration ?? 0;
    const detectedLanguage = channel?.detected_language ?? (language !== "auto" ? language : null);

    const rawUtterances = data.results?.utterances ?? [];
    const utterances =
      rawUtterances.length > 0
        ? rawUtterances
            .filter((u) => u.transcript.trim().length > 0)
            .map((u) => ({
              start: u.start,
              end: u.end,
              speaker: u.speaker ?? 0,
              transcript: u.transcript.trim(),
            }))
        : buildUtterancesFromWords(alternative?.words ?? [], transcript, duration);

    return reply({
      detectedLanguage,
      duration,
      transcript,
      utterances,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to transcribe audio.";
    return reply({ error: message }, { status: 500 });
  }
}
