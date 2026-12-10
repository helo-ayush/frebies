import { devEndpoint } from "@/lib/security/dev-endpoints";
import { badRequest } from "@/lib/security/errors";
import { buildFallbackSegmentsFromWords } from "./dub-deepgram";
import {
  DUB_TARGET_LANGUAGES,
  DUB_TRIP_DURATION_SEC,
  MAX_DUB_TRANSLATED_LINE_CHARS,
  computeDubTripWindows,
  getDubLanguageLabel,
  isDubCancelled,
  throwIfCancelled,
  timeoutSignal,
  type DeepgramWord,
  type DubLanguageCode,
  type DubSegment,
  type DubTargetLanguageCode,
  type DubTone,
  type DubTtsEngine,
} from "./dub-types";

// The LLM APIs (local fakes in test runs, see lib/security/dev-endpoints.ts).
const OPENROUTER_CHAT_URL = devEndpoint("OPENROUTER_CHAT_URL", "https://openrouter.ai/api/v1/chat/completions");
const NVIDIA_CHAT_URL = devEndpoint("NVIDIA_CHAT_URL", "https://integrate.api.nvidia.com/v1/chat/completions");
const SEGMENT_BATCH_SIZE = 90;
/**
 * Most the model may think before it answers. Unlimited, it thinks past 28k tokens on a 90-line batch and
 * never answers; capped, it stops thinking at the cap and writes the answer.
 */
const THINKING_TOKENS = 6_000;
const TRIP_LLM_MAX_WORDS = 1400;
/** Most tokens one answer may use, thinking included, whatever a caller asks for. */
const MAX_COMPLETION_TOKENS = 24_000;
/** Most characters a line may have per second of its time: well past what any voice says (about 18). */
const MAX_LINE_CHARS_PER_SEC = 30;

/** Token counts one LLM answer reported. Billing reads these. */
export type DubLlmUsage = {
  provider: "nvidia" | "openrouter";
  model: string;
  /** What the call was for: glossary, chunk, translate or fit. */
  purpose: string;
  promptTokens: number;
  completionTokens: number;
  reasoningTokens?: number;
  totalTokens: number;
  /** In US dollars, when the provider says. */
  costUsd?: number;
};

/** What every LLM call of one dub shares: the owner's stop signal, and where token counts go. */
export type DubLlmContext = {
  /** Aborts when the owner stops the dub: the request in flight ends and no other is sent. */
  signal?: AbortSignal | null;
  onUsage?: (usage: DubLlmUsage) => void;
  /** Put in front of each usage log line, such as the job id. */
  logTag?: string;
};

/**
 * Shortens a line the model made far too long for its time (a confused or misled answer), so one line
 * cannot ask the voice for minutes of speech. Lines of a normal length are left as they are.
 */
function clampLineToSlot(text: string, slotSec: number): string {
  const limit = Math.min(
    MAX_DUB_TRANSLATED_LINE_CHARS,
    Math.max(80, Math.ceil(Math.max(0, slotSec) * MAX_LINE_CHARS_PER_SEC)),
  );
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  const space = cut.lastIndexOf(" ");
  return (space > limit * 0.8 ? cut.slice(0, space) : cut).trim();
}

/** What the video is about and how its recurring names and terms read in one language. */
export type DubGlossary = {
  theme: string;
  terms: Array<{ source: string; target: string }>;
};

/** One glossary for a whole run: the theme, and each term's wording in every language of the run. */
export type DubRunGlossary = {
  theme: string;
  terms: Array<{ source: string; targets: Partial<Record<DubTargetLanguageCode, string>> }>;
};

export type TranslateDubInput = {
  segments: DubSegment[];
  sourceLanguage: DubLanguageCode | string;
  targetLanguage: DubTargetLanguageCode;
  tone: DubTone;
  engine?: DubTtsEngine;
  /** Read once for the whole video, so every batch names things the same way. */
  glossary?: DubGlossary | null;
  onTripProgress?: (tripIndex: number, totalTrips: number, label: string) => void;
  llm?: DubLlmContext;
};

const GLOSSARY_TRANSCRIPT_CHARS = 14_000;
const GLOSSARY_MAX_TERMS = 30;

/**
 * Reads the whole transcript once and writes down what the video is about and the names and terms that
 * must read the same every time they come up, in every language of the run. Translation batches only
 * see a window of lines, so without this a name or a technical term can change from one batch to the next.
 */
export async function buildDubGlossary(input: {
  sourceTexts: string[];
  sourceLanguage: DubLanguageCode | string;
  targetLanguages: DubTargetLanguageCode[];
  llm?: DubLlmContext;
}): Promise<DubRunGlossary | null> {
  const transcript = input.sourceTexts
    .map((t) => t.trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, GLOSSARY_TRANSCRIPT_CHARS);
  if (transcript.length < 40 || input.targetLanguages.length === 0) return null;
  const languages = input.targetLanguages.map((code) => ({ code, language: getDubLanguageLabel(code) }));
  const sourceLabel =
    input.sourceLanguage === "auto" ? "the language(s) spoken in it" : getDubLanguageLabel(input.sourceLanguage);

  const system = [
    `You prepare a dubbing glossary. Read the transcript (spoken in ${sourceLabel}) as a whole.`,
    "1. theme: one or two sentences on what the video is about, who is speaking to whom, and its register (casual, formal, technical, playful...).",
    `2. terms: up to ${GLOSSARY_MAX_TERMS} names and terms that must be translated the same way every time they come up: people, places, brands, products, titles, technical terms, coined words, catchphrases. Skip ordinary words.`,
    "For each term give the exact wording to use in every target language: keep names as they are, written in the target language's own script when it uses another script; use the established local term when there is one.",
    'Respond ONLY with JSON: {"theme":"...","terms":[{"source":"...","targets":{"<code>":"..."}}]} with one entry in targets for every code given.',
  ].join("\n");
  const payload = { targetLanguages: languages, transcript };

  try {
    const { content } = await callDubLlmWithCascade(system, JSON.stringify(payload), 4096, undefined, {
      purpose: "glossary",
      llm: input.llm,
    });
    const parsed = extractJsonObject(content);
    const theme = typeof parsed.theme === "string" ? parsed.theme.trim().slice(0, 400) : "";
    const terms: DubRunGlossary["terms"] = [];
    const inScript = (code: DubTargetLanguageCode, text: string) =>
      scriptGuard(code)(JSON.stringify({ segments: [{ translatedText: text }] }));
    for (const row of Array.isArray(parsed.terms) ? parsed.terms : []) {
      const item = row as { source?: unknown; targets?: unknown };
      if (typeof item.source !== "string" || !item.source.trim() || !item.targets || typeof item.targets !== "object") continue;
      const targets: Partial<Record<DubTargetLanguageCode, string>> = {};
      for (const { code } of languages) {
        const value = (item.targets as Record<string, unknown>)[code];
        // A term written in the wrong script would teach every batch the wrong thing: leave it out.
        if (typeof value === "string" && value.trim() && inScript(code, value)) targets[code] = value.trim().slice(0, 120);
      }
      if (Object.keys(targets).length > 0) terms.push({ source: item.source.trim().slice(0, 120), targets });
      if (terms.length >= GLOSSARY_MAX_TERMS) break;
    }
    if (!theme && terms.length === 0) return null;
    return { theme, terms };
  } catch (err) {
    if (isDubCancelled(err)) throw err;
    // Translation still works without it, batch by batch.
    return null;
  }
}

/** The part of a run's glossary for one language. */
export function glossaryFor(run: DubRunGlossary | null | undefined, code: DubTargetLanguageCode): DubGlossary | null {
  if (!run) return null;
  const terms = run.terms
    .filter((t) => t.targets[code])
    .map((t) => ({ source: t.source, target: t.targets[code]! }));
  if (!run.theme && terms.length === 0) return null;
  return { theme: run.theme, terms };
}

/** Prompt line and payload fields that carry the glossary into a translation or rewrite call. */
function glossaryRule(glossary: DubGlossary | null | undefined): string | null {
  if (!glossary || glossary.terms.length === 0) return glossary?.theme ? "`videoTopic` says what the whole video is about: keep its register." : null;
  return "`videoTopic` says what the whole video is about: keep its register. Wherever a `fixedTerms` source term appears, write exactly its `target` wording, every time.";
}

function glossaryPayload(glossary: DubGlossary | null | undefined): Record<string, unknown> {
  if (!glossary) return {};
  const lines = glossary.terms.length > 0 ? { fixedTerms: glossary.terms } : {};
  return { ...(glossary.theme ? { videoTopic: glossary.theme } : {}), ...lines };
}

export type ChunkAndTranslateInput = {
  words: DeepgramWord[];
  sourceLanguage: DubLanguageCode | string;
  targetLanguage: DubTargetLanguageCode;
  tone: DubTone;
  engine?: DubTtsEngine;
  autoTranslate?: boolean;
  onTripProgress?: (tripIndex: number, totalTrips: number, label: string) => void;
  llm?: DubLlmContext;
};

export type TranslateDubResult = {
  detectedLanguage: string;
  segments: DubSegment[];
  modelUsed: string;
};

function getOpenRouterKey(): string {
  return (process.env.OPENROUTER_API_KEY || "").trim();
}

function getNvidiaKey(): string {
  return (process.env.NVIDIA_API_KEY || "").trim();
}

/** First choice for dubbing translation: fast (~100+ tokens/s) and fluent in all dubbing languages. */
function getNvidiaModel(): string {
  return (process.env.NVIDIA_DUB_MODEL || "nvidia/nemotron-3.5-super-vl-120b-a12b").trim();
}

/** Writing systems each target language may use besides Latin (names such as "Minecraft" stay Latin). */
const TARGET_SCRIPTS: Record<string, string[]> = {
  hi: ["Devanagari"],
  mr: ["Devanagari"],
  bn: ["Bengali"],
  ta: ["Tamil"],
  te: ["Telugu"],
  gu: ["Gujarati"],
  pa: ["Gurmukhi"],
  ur: ["Arabic"],
  ar: ["Arabic"],
  fa: ["Arabic"],
  ja: ["Han", "Hiragana", "Katakana"],
  zh: ["Han"],
  ko: ["Hangul", "Han"],
  ru: ["Cyrillic"],
  uk: ["Cyrillic"],
  el: ["Greek"],
  he: ["Hebrew"],
  th: ["Thai"],
};

/**
 * Accepts a translation only when every translated line is written in the target language's own script
 * (plus Latin). Catches the stray letters fast models sometimes slip in, such as a Korean syllable inside Telugu.
 */
export function scriptGuard(targetLanguage: string): (content: string) => boolean {
  const own = (TARGET_SCRIPTS[targetLanguage] ?? []).map((name) => new RegExp(`\\p{Script=${name}}`, "u"));
  const latin = /\p{Script=Latin}/u;
  // Marks every script uses, such as the Japanese long-vowel sign.
  const shared = /[\p{Script=Common}\p{Script=Inherited}]/u;
  return (content) => {
    let parsed: Record<string, unknown>;
    try {
      parsed = extractJsonObject(content);
    } catch {
      return false;
    }
    const segs = Array.isArray(parsed.segments) ? parsed.segments : [];
    if (segs.length === 0) return false;
    for (const item of segs) {
      const text = item && typeof item === "object" ? (item as { translatedText?: unknown }).translatedText : null;
      if (typeof text !== "string") continue;
      for (const ch of text.replace(/\[[^\]]*\]|<[^>]*>/g, "")) {
        if (!/\p{L}/u.test(ch) || latin.test(ch) || shared.test(ch)) continue;
        if (!own.some((re) => re.test(ch))) return false;
      }
    }
    return true;
  };
}

/**
 * Fallback only: the same Nemotron 3.5 Super VL served by OpenRouter, free first. The paid route costs
 * money per token, so it is used only when OPENROUTER_ALLOW_PAID=1 is set (off by default).
 * No other model families: their free queues are far too slow for dubbing.
 */
function getOpenRouterModels(): string[] {
  const models = ["nvidia/nemotron-3.5-super-vl:free"];
  if ((process.env.OPENROUTER_ALLOW_PAID || "").trim() === "1") models.push("nvidia/nemotron-3.5-super-vl");
  return models;
}

/**
 * Keeps every translated line in the target language. Speech often mixes languages (borrowed words,
 * whole phrases in another language); without this, models sometimes leave such lines untranslated
 * or answer in the language the source borrows from.
 */
function targetLanguageRule(sourceLanguage: string, targetLabel: string): string {
  return [
    sourceLanguage === "auto"
      ? "The source language is auto-detected and a line may mix several languages. Treat ALL of each line's text as source: words and phrases in any language, including ones that look already translated, are part of the source and must be translated."
      : `The source is ${getDubLanguageLabel(sourceLanguage)}, but a line may also contain words or phrases from other languages. Treat ALL of each line's text as source and translate it.`,
    `Every translatedText must be written entirely in ${targetLabel}, from its first word to its last. A line left in the source language, or written in any language other than ${targetLabel}, even partly, is a wrong answer.`,
    `Keep only names, brands and fixed terms that ${targetLabel} speakers really say unchanged; everything else is ${targetLabel}.`,
  ].join("\n");
}

function targetCharsPerSecond(code: DubTargetLanguageCode): number {
  return DUB_TARGET_LANGUAGES.find((l) => l.code === code)?.charsPerSec ?? 14;
}

function toneInstruction(tone: DubTone): string {
  switch (tone) {
    case "conversational":
      return "Tone is warm, spontaneous everyday spoken speech. Favor subtle natural tags like [conversational], [laughs], or [sighs] only where the context genuinely fits.";
    case "narration":
      return "Tone is calm, clear documentary narration. Favor [calm] and occasional <emphasis> on key facts; avoid goofy tags.";
    case "cheerful":
      return "Tone is lively, energetic creator storytelling. Use [excited], [cheerful], [laughs], or <emphasis> naturally at upbeat moments.";
    default:
      return "Preserve the speaker's natural delivery and emotion using Drama 3 tags ([calm], [excited], [whispers], [sighs], [laughs], <emphasis>) only when genuine emotion or pacing shifts occur.";
  }
}

function extractJsonObject(raw: string): Record<string, unknown> {
  const cleaned = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace <= firstBrace) {
    throw new Error("LLM did not return structured JSON output.");
  }
  try {
    return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1)) as Record<string, unknown>;
  } catch (err) {
    // Models sometimes add a second object or a note after the JSON: take the first complete object
    // that parses, preferring one that holds the segments.
    let fallback: Record<string, unknown> | null = null;
    for (let start = cleaned.indexOf("{"); start !== -1; start = cleaned.indexOf("{", start + 1)) {
      const end = matchingBrace(cleaned, start);
      if (end === -1) continue;
      try {
        const obj = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
        if (Array.isArray(obj.segments)) return obj;
        fallback ??= obj;
      } catch {
        // keep looking
      }
    }
    if (fallback) return fallback;
    throw err;
  }
}

/** Index of the brace that closes the object opening at `start`, minding strings; -1 if none. */
function matchingBrace(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i += 1;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

type RawLlmUsage = {
  prompt_tokens?: unknown;
  completion_tokens?: unknown;
  total_tokens?: unknown;
  completion_tokens_details?: { reasoning_tokens?: unknown } | null;
  cost?: unknown;
};

function tokenCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;
}

/** Logs the token counts an answer reported and hands them to the dub (billing will read them). */
function reportUsage(
  raw: RawLlmUsage | null | undefined,
  meta: { provider: DubLlmUsage["provider"]; model: string; purpose: string; llm?: DubLlmContext },
): void {
  if (!raw || typeof raw !== "object") return;
  const promptTokens = tokenCount(raw.prompt_tokens);
  const completionTokens = tokenCount(raw.completion_tokens);
  const reasoning = tokenCount(raw.completion_tokens_details?.reasoning_tokens);
  const usage: DubLlmUsage = {
    provider: meta.provider,
    model: meta.model,
    purpose: meta.purpose,
    promptTokens,
    completionTokens,
    totalTokens: tokenCount(raw.total_tokens) || promptTokens + completionTokens,
    ...(reasoning > 0 ? { reasoningTokens: reasoning } : {}),
    ...(typeof raw.cost === "number" && Number.isFinite(raw.cost) ? { costUsd: raw.cost } : {}),
  };
  const tag = meta.llm?.logTag ? ` ${meta.llm.logTag}` : "";
  console.info(
    `[dub-llm]${tag} ${usage.purpose} ${usage.provider}/${usage.model} prompt=${usage.promptTokens} ` +
      `completion=${usage.completionTokens}${usage.reasoningTokens ? ` reasoning=${usage.reasoningTokens}` : ""} ` +
      `total=${usage.totalTokens}${usage.costUsd !== undefined ? ` cost=$${usage.costUsd}` : ""}`,
  );
  try {
    meta.llm?.onUsage?.(usage);
  } catch {
    // Counting must never break the dub.
  }
}

async function postChatCompletion(params: {
  url: string;
  apiKey: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  extraHeaders?: Record<string, string>;
  extraBody?: Record<string, unknown>;
  maxTokens?: number;
  timeoutMs?: number;
  provider: DubLlmUsage["provider"];
  purpose: string;
  llm?: DubLlmContext;
}): Promise<string> {
  throwIfCancelled(params.llm?.signal);
  const { signal, done } = timeoutSignal(params.timeoutMs ?? 110_000, params.llm?.signal);

  try {
    const res = await fetch(params.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        "Content-Type": "application/json",
        ...params.extraHeaders,
      },
      body: JSON.stringify({
        model: params.model,
        temperature: 0.25,
        ...params.extraBody,
        max_tokens: Math.min(MAX_COMPLETION_TOKENS, params.maxTokens ?? 16384),
        messages: [
          { role: "system", content: params.systemPrompt },
          { role: "user", content: params.userPrompt },
        ],
      }),
      signal,
      cache: "no-store",
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`${params.model} returned HTTP ${res.status}: ${detail.slice(0, 200)}`);
    }

    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: RawLlmUsage | null;
    };
    reportUsage(json.usage, {
      provider: params.provider,
      model: params.model,
      purpose: params.purpose,
      llm: params.llm,
    });
    const rawContent = json.choices?.[0]?.message?.content;
    const content =
      typeof rawContent === "string" ? rawContent.replace(/<think>[\s\S]*?<\/think>/gi, "").trim() : rawContent;
    if (!content || typeof content !== "string") {
      throw new Error(`${params.model} returned empty output.`);
    }
    return content;
  } catch (err) {
    throwIfCancelled(params.llm?.signal);
    throw err;
  } finally {
    done();
  }
}

function buildExtraBodyForModel(model: string): Record<string, unknown> | undefined {
  if (model.startsWith("nvidia/nemotron")) {
    // Thinking on, as on NVIDIA: far fewer lines slip into the wrong language.
    return { reasoning: { enabled: true, max_tokens: THINKING_TOKENS } };
  }
  if (model.startsWith("openai/") || model.startsWith("google/")) {
    return { response_format: { type: "json_object" } };
  }
  return undefined;
}

async function callDubLlmWithCascade(
  systemPrompt: string,
  userPrompt: string,
  preferredMaxTokens = 16384,
  /** Rejects an answer that should not be used, such as one in the wrong script. */
  accept: (content: string) => boolean = () => true,
  call?: { purpose?: string; llm?: DubLlmContext },
): Promise<{ content: string; modelUsed: string }> {
  const orKey = getOpenRouterKey();
  const errors: string[] = [];
  const purpose = call?.purpose || "translate";
  const llm = call?.llm;
  // An answer that failed the check, kept in case nothing better comes.
  let spare: { content: string; modelUsed: string } | null = null;

  const nvKey = getNvidiaKey();
  if (nvKey) {
    const model = getNvidiaModel();
    // Thinking is on: the model checks its own lines (far fewer slips into the wrong language), and its
    // reasoning comes back apart from the answer. Its tokens count toward max_tokens, so it gets its own room.
    const maxTokens = preferredMaxTokens + THINKING_TOKENS;
    // A stuck request hands over instead of stalling the job.
    const timeoutMs = Math.min(480_000, 60_000 + Math.ceil(maxTokens / 60) * 1000);
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const content = await postChatCompletion({
          url: NVIDIA_CHAT_URL,
          apiKey: nvKey,
          model,
          systemPrompt,
          userPrompt,
          maxTokens,
          timeoutMs,
          extraBody: { chat_template_kwargs: { enable_thinking: true, reasoning_budget: THINKING_TOKENS } },
          provider: "nvidia",
          purpose,
          llm,
        });
        if (accept(content)) return { content, modelUsed: model };
        spare ??= { content, modelUsed: model };
        errors.push(`nvidia/${model}: answer failed the script check (attempt ${attempt})`);
      } catch (err) {
        if (isDubCancelled(err)) throw err;
        errors.push(`nvidia/${model}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  if (orKey) {
    const models = getOpenRouterModels();
    outer: for (const model of models) {
      const tokenBudgets = model.endsWith(":free")
        ? [preferredMaxTokens, 8192]
        : [Math.min(preferredMaxTokens, 8192), 4096, 2400];

      for (let i = 0; i < tokenBudgets.length; i += 1) {
        try {
          const content = await postChatCompletion({
            url: OPENROUTER_CHAT_URL,
            apiKey: orKey,
            model,
            systemPrompt,
            userPrompt,
            maxTokens: tokenBudgets[i] + THINKING_TOKENS,
            // The 110 s default: long enough for a free-queue answer, short enough not to stall the dub.
            timeoutMs: 110_000,
            extraHeaders: {
              "HTTP-Referer": process.env.NEXT_PUBLIC_SITE_URL || "https://frebies.app",
              "X-Title": "frebies AI Dubbing Studio",
            },
            // `usage.include` asks OpenRouter for the cost of the answer along with its token counts.
            extraBody: { ...buildExtraBodyForModel(model), usage: { include: true } },
            provider: "openrouter",
            purpose,
            llm,
          });
          if (accept(content)) return { content, modelUsed: model };
          spare ??= { content, modelUsed: model };
          errors.push(`openrouter/${model}: answer failed the script check`);
          break;
        } catch (err) {
          if (isDubCancelled(err)) throw err;
          const msg = err instanceof Error ? err.message : String(err);
          errors.push(`openrouter/${model}: ${msg}`);
          if (/\b401\b/.test(msg)) break outer;
          if (!/\b402\b/.test(msg)) break;
        }
      }
    }
  }

  if (spare) return spare;
  throw new Error(
    errors[0] || "Neither NVIDIA_API_KEY nor OPENROUTER_API_KEY is configured for dubbing translation.",
  );
}

/**
 * Find the cleanest sentence-end + pause-gap word boundary near a target index or timestamp.
 */
function findBestWordSplitIndex(words: DeepgramWord[], minIdx: number, maxIdx: number): number {
  const safeMin = Math.max(1, minIdx);
  const safeMax = Math.min(words.length - 1, maxIdx);
  if (safeMax <= safeMin) return safeMin;

  let splitAt = Math.floor((safeMin + safeMax) / 2);
  let bestScore = -1;

  for (let i = safeMin; i <= safeMax; i += 1) {
    const gap = Math.max(0, words[i].start - words[i - 1].end);
    const endsSent = /[.!?।。！？]$/.test(words[i - 1].punctuatedWord) ? 1 : 0;
    const spkSwitch =
      typeof words[i].speaker === "number" &&
      typeof words[i - 1].speaker === "number" &&
      words[i].speaker !== words[i - 1].speaker
        ? 1.2
        : 0;
    const score = gap * 4 + endsSent * 1.5 + spkSwitch;
    if (score > bestScore) {
      bestScore = score;
      splitAt = i;
    }
  }
  return splitAt;
}

/**
 * Partition word-timestamp streams into 30-minute chronological trips (e.g., 2 hours = 4 trips),
 * snapping each cut to the cleanest sentence/pause boundary within +-45s of the 30m mark.
 */
function splitWordsIntoTimeTrips(
  words: DeepgramWord[],
  tripDurationSec = DUB_TRIP_DURATION_SEC,
): Array<{ tripIndex: number; label: string; words: DeepgramWord[] }> {
  if (words.length === 0) return [];
  const lastEnd = words[words.length - 1].end;
  const firstStart = words[0].start;
  const spanSec = lastEnd - firstStart;

  if (spanSec <= tripDurationSec + 30) {
    const startMin = Math.floor(firstStart / 60);
    const endMin = Math.max(startMin + 1, Math.ceil(lastEnd / 60));
    return [{ tripIndex: 0, label: `Trip 1/1 (${startMin}m–${endMin}m)`, words }];
  }

  const baseWindows = computeDubTripWindows(lastEnd, tripDurationSec);
  const trips: Array<{ tripIndex: number; label: string; words: DeepgramWord[] }> = [];
  let cursor = 0;

  for (let t = 0; t < baseWindows.length && cursor < words.length; t += 1) {
    const win = baseWindows[t];
    if (t === baseWindows.length - 1) {
      trips.push({ tripIndex: trips.length, label: win.label, words: words.slice(cursor) });
      break;
    }

    const boundarySec = win.endSec;
    let lo = cursor + 1;
    let hi = words.length - 1;
    while (lo < words.length && words[lo].start < boundarySec - 45) lo += 1;
    while (hi > lo && words[hi].end > boundarySec + 45) hi -= 1;

    let cutIdx = lo;
    if (hi > lo) {
      cutIdx = findBestWordSplitIndex(words, lo, hi);
    } else {
      while (cutIdx < words.length && words[cutIdx].start < boundarySec) cutIdx += 1;
    }

    cutIdx = Math.max(cursor + 1, Math.min(words.length, cutIdx));
    trips.push({
      tripIndex: trips.length,
      label: win.label,
      words: words.slice(cursor, cutIdx),
    });
    cursor = cutIdx;
  }

  if (cursor < words.length && trips.length > 0) {
    trips[trips.length - 1].words.push(...words.slice(cursor));
  }

  return trips.map((tr, idx) => ({
    ...tr,
    tripIndex: idx,
    label: tr.label.replace(/\/\d+/, `/${trips.length}`),
  }));
}

function splitWordSubBatches(words: DeepgramWord[], maxWords = TRIP_LLM_MAX_WORDS): DeepgramWord[][] {
  if (words.length <= maxWords) return words.length > 0 ? [words] : [];
  const batches: DeepgramWord[][] = [];
  let start = 0;
  while (start < words.length) {
    if (words.length - start <= maxWords + 120) {
      batches.push(words.slice(start));
      break;
    }
    const splitAt = findBestWordSplitIndex(
      words,
      start + Math.floor(maxWords * 0.72),
      start + maxWords,
    );
    batches.push(words.slice(start, splitAt));
    start = splitAt;
  }
  return batches;
}

type PacingProfile = "slow_deliberate" | "relaxed_measured" | "natural_conversational" | "fast_energetic";

function classifyPacingProfile(wordsPerSec: number): {
  pacingProfile: PacingProfile;
  cadenceFactor: number;
  recommendedPacingTags: string[];
} {
  const cadenceFactor = Math.max(0.72, Math.min(1.22, wordsPerSec / 2.4));
  if (wordsPerSec < 1.85) {
    return {
      pacingProfile: "slow_deliberate",
      cadenceFactor,
      recommendedPacingTags: ["[calm]", "[sighs]", "[hesitant]", "[empathetic]", "[serious]"],
    };
  }
  if (wordsPerSec < 2.25) {
    return {
      pacingProfile: "relaxed_measured",
      cadenceFactor,
      recommendedPacingTags: ["[calm]", "[conversational]", "[empathetic]", "[curious]"],
    };
  }
  if (wordsPerSec <= 2.7) {
    return {
      pacingProfile: "natural_conversational",
      cadenceFactor,
      recommendedPacingTags: ["[conversational]", "[confident]", "[cheerful]", "[curious]", "[surprised]"],
    };
  }
  return {
    pacingProfile: "fast_energetic",
    cadenceFactor,
    recommendedPacingTags: ["[excited]", "[cheerful]", "[confident]", "[surprised]", "[laughs]"],
  };
}

function estimateSpokenWordCount(text: string): number {
  const stripped = text
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/<[^>]+>/g, " ")
    .trim();
  if (!stripped) return 0;
  const tokens = stripped.split(/\s+/).filter(Boolean);
  // CJK scripts have no whitespace between words; approximate ~2.2 chars per spoken word
  if (tokens.length <= 2 && stripped.replace(/\s+/g, "").length >= 10) {
    return Math.max(tokens.length, Math.round(stripped.replace(/\s+/g, "").length / 2.2));
  }
  return tokens.length;
}

function computeWordWindowCadence(words: DeepgramWord[], baseCps: number): {
  effectiveCharsPerSec: number;
  wordsPerSec: number;
  pacingProfile: PacingProfile;
  recommendedPacingTags: string[];
  bySpeaker: Record<string, { wordsPerSec: number; effectiveCharsPerSec: number; pacingProfile: PacingProfile }>;
} {
  if (words.length === 0) {
    return {
      effectiveCharsPerSec: baseCps,
      wordsPerSec: 2.4,
      pacingProfile: "natural_conversational",
      recommendedPacingTags: ["[conversational]", "[confident]", "[curious]"],
      bySpeaker: {},
    };
  }

  let activeSec = 0;
  const spkWords = new Map<number, DeepgramWord[]>();
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    const spk = w.speaker ?? 0;
    const list = spkWords.get(spk) ?? [];
    list.push(w);
    spkWords.set(spk, list);

    activeSec += Math.max(0.08, w.end - w.start);
    if (i > 0) {
      const gap = Math.max(0, w.start - words[i - 1].end);
      if (gap < 1.1) activeSec += gap;
    }
  }
  activeSec = Math.max(0.6, activeSec);

  const wordsPerSec = Number((words.length / activeSec).toFixed(2));
  const overall = classifyPacingProfile(wordsPerSec);

  const bySpeaker: Record<string, { wordsPerSec: number; effectiveCharsPerSec: number; pacingProfile: PacingProfile }> = {};
  for (const [spk, list] of spkWords.entries()) {
    let spkActiveSec = 0;
    for (let i = 0; i < list.length; i += 1) {
      spkActiveSec += Math.max(0.08, list[i].end - list[i].start);
      if (i > 0) {
        const gap = Math.max(0, list[i].start - list[i - 1].end);
        if (gap < 1.1) spkActiveSec += gap;
      }
    }
    const spkWps = Number((list.length / Math.max(0.5, spkActiveSec)).toFixed(2));
    const spkCls = classifyPacingProfile(spkWps);
    bySpeaker[`spk_${spk}`] = {
      wordsPerSec: spkWps,
      effectiveCharsPerSec: Number((baseCps * spkCls.cadenceFactor).toFixed(1)),
      pacingProfile: spkCls.pacingProfile,
    };
  }

  return {
    effectiveCharsPerSec: Number((baseCps * overall.cadenceFactor).toFixed(1)),
    wordsPerSec,
    pacingProfile: overall.pacingProfile,
    recommendedPacingTags: overall.recommendedPacingTags,
    bySpeaker,
  };
}

function computeSegmentCadence(sourceText: string, durationSec: number, baseCps: number): {
  segCps: number;
  wordsPerSec: number;
  pacingStyle: PacingProfile;
  recommendedPacingTags: string[];
} {
  const safeDur = Math.max(0.6, durationSec);
  const wordCount = Math.max(1, estimateSpokenWordCount(sourceText));
  const wordsPerSec = Number((wordCount / safeDur).toFixed(2));
  const cls = classifyPacingProfile(wordsPerSec);
  return {
    segCps: Number((baseCps * cls.cadenceFactor).toFixed(1)),
    wordsPerSec,
    pacingStyle: cls.pacingProfile,
    recommendedPacingTags: cls.recommendedPacingTags,
  };
}

const DRAMA3_TAG_PROMPT = [
  "Fish Audio Drama 3 natural-language stage direction rules (weave authentic emotion into almost every line):",
  "- Each line may include heard vocal cues from listening to the original voice (`heardEmotion`, `heardDirection`, `heardArousal`, `heardEvents`, `loudnessDb`). TRUST what was actually heard in the original audio!",
  "- Place natural-language square-bracket stage directions BEFORE the emotional phrase, mirroring the real voice acting:",
  "  * Examples: [calm, steady, matter-of-fact], [tense, urgent, raised voice], [frustrated, sharp, clipped], [soft, worried, hesitating], [warm, earnest, sincere], [serious, solemn], [sad, heavy voice], [dryly amused], [excited, fast, breathless], [whispering, secretive], [disbelieving, sharp].",
  "  * If `heardEvents` lists sounds heard in that line (`laughs`, `chuckles`, `sighs`, `gasps`, `whispers`, `clears throat`, `inhales`, `exhales`, `sobs`, `shouts`), weave matching cues like [sighs] or [chuckles] naturally where they occur.",
  "- ANTI-HAPPY BIAS RULE: NEVER invent [happy] or [cheerful] unless the speaker and `heardEmotion`/`heardDirection` are genuinely upbeat or joyful! Informative, serious, tense, worried, or neutral speech MUST NOT sound artificially cheerful.",
  "- SLOW/SOFT PACING RULE: When `pacingStyle` is slow (`slow_deliberate` or `relaxed_measured`) or `heardArousal` is `low`, keep wording concise and insert `...` or ` — ` between clauses so the actor pauses and speaks deliberately. For `high` arousal or `fast_energetic`, use direct punchy phrasing with expressive `!` / `?`.",
  "- NEVER use angle-bracket XML tags like `<slow>`, `<fast>`, or `<emphasis>`. Keep all spoken words strictly in the target language (bracketed cues remain concise English stage directions).",
].join("\n");

const INDEXTTS_TAGFREE_PROMPT = [
  "IndexTTS 2.5 Clean Spoken Prose + Structured Emotion Rules:",
  "- Write PURE natural spoken dialogue in `translatedText` with ZERO square-bracket tags ([calm], [excited], etc.) and ZERO XML/SSML tags (<slow>, <emphasis>, etc.). Punctuation (commas, `...`, `!`, `?`, `—`) handles natural phrasing.",
  "- SLOW-PACED DELIVERY RULE: When a speaker or chunk is slow (`slow_deliberate` or `relaxed_measured`), keep the wording spare (~70%–85% of budget) and use `...` or `—` between clauses.",
  "- Classify each line's delivery emotion in `" +
    'emotion`' +
    "` (`happy` | `angry` | `sad` | `afraid` | `disgusted` | `melancholic` | `surprised` | `calm` | `neutral`) and `" +
    'intensity`' +
    "` (`0.25` to `0.85`). IndexTTS uses native prosody transfer from the original audio + this structured emotion metadata.",
].join("\n");

function stripMarkupForIndexTts(text: string): string {
  return text
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Map structured LLM emotion label + intensity into IndexTTS 2.5's 8-float [happy, angry, sad, afraid, disgusted, melancholic, surprised, calm] vector. */
export function emotionLabelToVector(emotion?: string, intensity = 0.55): number[] | undefined {
  if (!emotion) return undefined;
  const k = emotion.trim().toLowerCase();
  if (!k || k === "neutral" || k === "conversational") return undefined;
  const lvl = Math.max(0.2, Math.min(0.8, Number.isFinite(intensity) ? intensity : 0.55));
  const vec = [0, 0, 0, 0, 0, 0, 0, 0];
  switch (k) {
    case "happy":
    case "cheerful":
      vec[0] = Number(lvl.toFixed(2));
      return vec;
    case "excited":
      vec[0] = Number((lvl * 0.7).toFixed(2));
      vec[6] = Number((lvl * 0.35).toFixed(2));
      return vec;
    case "angry":
      vec[1] = Number(lvl.toFixed(2));
      return vec;
    case "sad":
      vec[2] = Number(lvl.toFixed(2));
      return vec;
    case "afraid":
    case "fearful":
    case "hesitant":
      vec[3] = Number(lvl.toFixed(2));
      return vec;
    case "disgusted":
      vec[4] = Number(lvl.toFixed(2));
      return vec;
    case "melancholic":
    case "empathetic":
      vec[5] = Number(lvl.toFixed(2));
      return vec;
    case "surprised":
    case "curious":
      vec[6] = Number(lvl.toFixed(2));
      return vec;
    case "calm":
    case "serious":
    case "warm":
    case "confident":
      vec[7] = Number((lvl * 0.85).toFixed(2));
      return vec;
    default:
      return undefined;
  }
}

async function callChunkAndTranslateWindow(
  batchWords: DeepgramWord[],
  batchTag: string,
  input: ChunkAndTranslateInput,
  contextTail: string,
): Promise<{ detectedLanguage: string; segments: DubSegment[]; modelUsed: string }> {
  const sourceLabel =
    input.sourceLanguage === "auto" ? "auto-detected source language" : getDubLanguageLabel(input.sourceLanguage);
  const targetLabel = getDubLanguageLabel(input.targetLanguage);
  const baseCps = targetCharsPerSecond(input.targetLanguage);
  const cadence = computeWordWindowCadence(batchWords, baseCps);
  const autoTranslate = input.autoTranslate !== false;
  const useIndexTts = input.engine === "indextts";

  const systemPrompt = [
    "You are an expert AI video dubbing script director and semantic segmenter.",
    "You receive word-by-word ASR timestamps (`w`: word, `s`: start seconds, `e`: end seconds, `spk`: speaker id).",
    "Task 1 — Natural Sentence & Pause-Based Chunking:",
    "- Group consecutive words into natural dubbing sentence/clause segments using timestamp gaps (pauses >= 0.25s), speaker switches, punctuation, and grammatical completeness.",
    "- Ideal chunk duration is roughly 2.2s to 7.0s (1–2 natural spoken clauses). Never split in the middle of an idiom or core verb phrase unless there is a clear pause.",
    "- Every word in the input must belong cleanly to exactly one chunk in strict chronological order, using `s` of the chunk's first word for `startSec` and `e` of the chunk's last word for `endSec`.",
    autoTranslate
      ? [
          `Task 2 — Dynamic Cadence & Expressive Dubbing Translation (${sourceLabel} -> ${targetLabel}):`,
          `- Speaker cadence analysis for this window: ${cadence.wordsPerSec} words/sec (${cadence.pacingProfile}, dynamic budget ~${cadence.effectiveCharsPerSec} chars/sec vs baseline ${baseCps}). Adapt per chunk using bySpeaker + local word density: if a chunk has slow wide-spaced timestamps (< 1.85 words/sec), keep translated words sparse (~70%–85% of budget) so it matches the slow pace; if a chunk has rapid dense speech (> 2.7 words/sec), fit the full idea clearly up to ~100% of maxChars without bloated filler.`,
          `- Aim for natural 1.0x spoken rhythm within each chunk's dynamic round(durationSec * speakerCps) ceiling — never pack redundant filler words ("you see,", "in fact,", "honestly,") that force TTS speed-up.`,
          `- ${toneInstruction(input.tone)}`,
          targetLanguageRule(input.sourceLanguage, targetLabel),
          useIndexTts ? INDEXTTS_TAGFREE_PROMPT : DRAMA3_TAG_PROMPT,
        ].join("\n")
      : `Clean up punctuation for sourceText and leave translatedText as empty string "".`,
    useIndexTts
      ? 'Respond ONLY with valid JSON matching: {"detectedLanguage":"<language name>","segments":[{"startSec":0.12,"endSec":4.35,"speaker":0,"sourceText":"...","translatedText":"...","emotion":"calm","intensity":0.55}]}'
      : 'Respond ONLY with valid JSON matching: {"detectedLanguage":"<language name>","segments":[{"startSec":0.12,"endSec":4.35,"speaker":0,"sourceText":"...","translatedText":"..."}]}',
  ].join("\n");

  const payload = {
    previousContext: contextTail || undefined,
    targetLanguage: targetLabel,
    baselineCharsPerSec: baseCps,
    speakerCadence: cadence,
    words: batchWords.map((w) => ({
      w: w.punctuatedWord,
      s: Number(w.start.toFixed(2)),
      e: Number(w.end.toFixed(2)),
      spk: w.speaker ?? 0,
    })),
  };

  const { content, modelUsed } = await callDubLlmWithCascade(
    systemPrompt,
    JSON.stringify(payload),
    16384,
    scriptGuard(input.targetLanguage),
    { purpose: "chunk", llm: input.llm },
  );
  const parsed = extractJsonObject(content);
  const detectedLanguage =
    typeof parsed.detectedLanguage === "string" && parsed.detectedLanguage.trim()
      ? parsed.detectedLanguage.trim().slice(0, 60)
      : getDubLanguageLabel(input.sourceLanguage);

  const rawSegs = Array.isArray(parsed.segments) ? parsed.segments : [];
  const minStart = batchWords[0]?.start ?? 0;
  const maxEnd = batchWords[batchWords.length - 1]?.end ?? minStart + 1;

  const segments: DubSegment[] = [];
  let lastEnd = 0;

  for (let i = 0; i < rawSegs.length; i += 1) {
    const item = rawSegs[i];
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const sourceText = typeof obj.sourceText === "string" ? obj.sourceText.trim() : "";
    const translatedText = typeof obj.translatedText === "string" ? obj.translatedText.trim() : "";
    if (!sourceText && !translatedText) continue;

    const rawS = typeof obj.startSec === "number" && Number.isFinite(obj.startSec) ? obj.startSec : minStart;
    const rawE = typeof obj.endSec === "number" && Number.isFinite(obj.endSec) ? obj.endSec : rawS + 2;
    const clampedS = Math.max(lastEnd, Math.max(0, rawS));
    const clampedE = Math.min(maxEnd + 0.5, Math.max(clampedS + 0.35, rawE));
    lastEnd = clampedS;

    const cleanTranslated = clampLineToSlot(
      useIndexTts ? stripMarkupForIndexTts(translatedText || sourceText) : translatedText || sourceText,
      clampedE - clampedS,
    );
    const rawEmo = typeof obj.emotion === "string" ? obj.emotion.trim().toLowerCase().slice(0, 40) : undefined;
    const rawInt = typeof obj.intensity === "number" && Number.isFinite(obj.intensity) ? obj.intensity : 0.55;
    const emoVector = useIndexTts ? emotionLabelToVector(rawEmo, rawInt) : undefined;

    segments.push({
      id: `seg_${batchTag}_${segments.length + 1}`,
      startSec: Number(clampedS.toFixed(2)),
      endSec: Number(clampedE.toFixed(2)),
      sourceText: (sourceText || cleanTranslated).slice(0, MAX_DUB_TRANSLATED_LINE_CHARS),
      translatedText: autoTranslate ? cleanTranslated : "",
      speaker: typeof obj.speaker === "number" ? obj.speaker : 0,
      ...(rawEmo ? { emotion: rawEmo } : {}),
      ...(emoVector ? { emoVector } : {}),
    });
  }

  if (segments.length === 0) {
    throw new Error("OpenRouter returned zero segments for this window.");
  }

  // Guard against truncated LLM output dropping the tail of a large 30-min trip
  const coveredEnd = segments[segments.length - 1].endSec;
  const totalWindowSpan = Math.max(0.1, maxEnd - minStart);
  const coveredSpan = Math.max(0, coveredEnd - segments[0].startSec);
  if (batchWords.length > 350 && coveredSpan < totalWindowSpan * 0.68) {
    throw new Error("Window output truncated early; bisecting for full coverage.");
  }

  return { detectedLanguage, segments, modelUsed };
}

async function chunkAndTranslateWordWindowWithBisect(
  batchWords: DeepgramWord[],
  batchTag: string,
  input: ChunkAndTranslateInput,
  contextTail: string,
  depth = 0,
): Promise<{ detectedLanguage: string; segments: DubSegment[]; modelUsed: string }> {
  try {
    return await callChunkAndTranslateWindow(batchWords, batchTag, input, contextTail);
  } catch (err) {
    if (isDubCancelled(err)) throw err;
    if (batchWords.length >= 240 && depth < 3) {
      const midIdx = findBestWordSplitIndex(
        batchWords,
        Math.floor(batchWords.length * 0.38),
        Math.floor(batchWords.length * 0.62),
      );
      const leftWords = batchWords.slice(0, midIdx);
      const rightWords = batchWords.slice(midIdx);
      const leftRes = await chunkAndTranslateWordWindowWithBisect(
        leftWords,
        `${batchTag}a`,
        input,
        contextTail,
        depth + 1,
      );
      const rightContext = leftWords
        .slice(-18)
        .map((w) => w.punctuatedWord)
        .join(" ");
      const rightRes = await chunkAndTranslateWordWindowWithBisect(
        rightWords,
        `${batchTag}b`,
        input,
        rightContext,
        depth + 1,
      );
      return {
        detectedLanguage: leftRes.detectedLanguage || rightRes.detectedLanguage,
        segments: [...leftRes.segments, ...rightRes.segments],
        modelUsed: rightRes.modelUsed || leftRes.modelUsed,
      };
    }
  }

  const fallback = buildFallbackSegmentsFromWords(batchWords);
  if (input.autoTranslate === false) {
    return {
      detectedLanguage: getDubLanguageLabel(input.sourceLanguage),
      segments: fallback,
      modelUsed: "fallback-gap-segmenter",
    };
  }
  return await translateDubSegments({
    segments: fallback,
    sourceLanguage: input.sourceLanguage,
    targetLanguage: input.targetLanguage,
    tone: input.tone,
    llm: input.llm,
  });
}

/**
 * Primary OpenRouter (Nemotron 3 Ultra) pipeline: divides long media into 30-minute
 * chronological trips (e.g., 2 hours = 4 trips of 30 minutes each), semantically chunks
 * Deepgram word timestamps at pause gaps, and batch-translates with Drama 3 expression tags.
 */
export async function chunkAndTranslateWordsWithOpenRouter(
  input: ChunkAndTranslateInput,
): Promise<TranslateDubResult> {
  if (input.words.length === 0) {
    return {
      detectedLanguage: getDubLanguageLabel(input.sourceLanguage),
      segments: [],
      modelUsed: "none",
    };
  }

  const trips = splitWordsIntoTimeTrips(input.words, DUB_TRIP_DURATION_SEC);
  const mergedSegments: DubSegment[] = [];
  let detectedLanguage = getDubLanguageLabel(input.sourceLanguage);
  let modelUsed = getOpenRouterModels()[0];
  let prevContextTail = "";

  for (const trip of trips) {
    input.onTripProgress?.(trip.tripIndex, trips.length, trip.label);

    const subBatches = splitWordSubBatches(trip.words, TRIP_LLM_MAX_WORDS);
    for (let sIdx = 0; sIdx < subBatches.length; sIdx += 1) {
      throwIfCancelled(input.llm?.signal);
      const subWords = subBatches[sIdx];
      const part = await chunkAndTranslateWordWindowWithBisect(
        subWords,
        `${trip.tripIndex}_${sIdx}`,
        input,
        prevContextTail,
      );

      if (mergedSegments.length === 0 && part.detectedLanguage) {
        detectedLanguage = part.detectedLanguage;
      }
      if (part.modelUsed && part.modelUsed !== "fallback-gap-segmenter") {
        modelUsed = part.modelUsed;
      }
      for (const seg of part.segments) {
        mergedSegments.push({
          ...seg,
          id: `seg_${mergedSegments.length + 1}`,
        });
      }
      prevContextTail = subWords
        .slice(-18)
        .map((w) => w.punctuatedWord)
        .join(" ");
    }
  }

  return {
    detectedLanguage,
    segments: mergedSegments,
    modelUsed,
  };
}

async function translateBatch(
  batch: DubSegment[],
  contextBefore: DubSegment[],
  input: TranslateDubInput,
): Promise<{
  detectedLanguage: string;
  translations: Map<string, string>;
  emotions: Map<string, { emotion?: string; emoVector?: number[] }>;
  modelUsed: string;
}> {
  const sourceLabel =
    input.sourceLanguage === "auto" ? "auto-detected source language" : getDubLanguageLabel(input.sourceLanguage);
  const targetLabel = getDubLanguageLabel(input.targetLanguage);
  const cps = targetCharsPerSecond(input.targetLanguage);
  const useIndexTts = input.engine === "indextts";

  const systemPrompt = [
    useIndexTts
      ? "You are an expert audiovisual dubbing localization specialist for IndexTTS 2.5."
      : "You are an expert audiovisual dubbing localization specialist for Fish Audio S2 Pro / Drama 3.",
    `Translate spoken dialogue lines from ${sourceLabel} into natural spoken ${targetLabel}.`,
    targetLanguageRule(input.sourceLanguage, targetLabel),
    toneInstruction(input.tone),
    useIndexTts ? INDEXTTS_TAGFREE_PROMPT : DRAMA3_TAG_PROMPT,
    "Dynamic Cadence & Expressive Sync Rules:",
    "- Each segment provides its own measured `segCps`, `pacingStyle`, `recommendedPacingTags`, and character budget (`minChars`, `targetChars`, `maxChars`).",
    useIndexTts
      ? "- Respect `pacingStyle`: for `slow_deliberate` or `relaxed_measured` lines, keep wording concise (~70%–85% of budget) and use `...` / `—` pauses, and return clean prose WITHOUT brackets."
      : "- When `heardDirection`, `heardEmotion`, or `heardEvents` exist on a segment, translate those acoustic cues directly into an accurate [stage direction] bracket cue (e.g. [tense, urgent], [calm, serious], [soft, worried]) and matching emotional word choice in " +
        targetLabel +
        ". Respect `pacingStyle` and `heardArousal` for pauses (`...`, `—`) vs emphasis!",
    "- Keep each line within `minChars..maxChars` (never exceed `maxChars`, and never pad with filler bloat) so the voice speaks comfortably near 1.0x speed.",
    "- Preserve numbers, proper nouns, and conversational flow.",
    ...(glossaryRule(input.glossary) ? [`- ${glossaryRule(input.glossary)}`] : []),
    "- Never output translator notes or markdown outside the JSON object.",
    useIndexTts
      ? 'Respond ONLY as valid JSON: {"detectedLanguage":"<language name>","segments":[{"id":"...","translatedText":"...","emotion":"calm","intensity":0.55}]}'
      : 'Respond ONLY as valid JSON: {"detectedLanguage":"<language name>","segments":[{"id":"...","translatedText":"..."}]}',
    `Before answering, check every translatedText once more: each one must be entirely in ${targetLabel}.`,
  ].join("\n");

  const payload = {
    contextBefore: contextBefore.map((seg) => ({
      sourceText: seg.sourceText,
      translatedText: seg.translatedText || undefined,
    })),
    targetLanguage: targetLabel,
    translateEveryLineInto: targetLabel,
    ...glossaryPayload(input.glossary),
    baselineCharsPerSec: cps,
    segments: batch.map((seg) => {
      const durationSec = Math.max(0.6, Number((seg.endSec - seg.startSec).toFixed(2)));
      const segCadence = computeSegmentCadence(seg.sourceText, durationSec, cps);
      // Sized from how fast the dubbing voice really speaks, so the line fills its own time.
      const fits = durationSec * voiceCharsPerSecond(input.targetLanguage);
      const maxChars = Math.max(10, Math.round(fits * 1.05));
      const targetChars = Math.max(8, Math.round(fits * 0.92));
      return {
        id: seg.id,
        durationSec,
        sourceWordsPerSec: segCadence.wordsPerSec,
        segCps: segCadence.segCps,
        pacingStyle: segCadence.pacingStyle,
        ...(useIndexTts ? {} : { recommendedPacingTags: segCadence.recommendedPacingTags }),
        ...(seg.emotion ? { heardEmotion: seg.emotion } : {}),
        ...(seg.audioDirection ? { heardDirection: seg.audioDirection } : {}),
        ...(seg.arousal ? { heardArousal: seg.arousal } : {}),
        ...(seg.audioEvents && seg.audioEvents.length > 0 ? { heardEvents: seg.audioEvents } : {}),
        ...(typeof seg.loudnessDb === "number" ? { loudnessDb: seg.loudnessDb } : {}),
        minChars: Math.max(6, Math.round(targetChars * 0.72)),
        targetChars,
        maxChars,
        text: seg.sourceText.trim(),
      };
    }),
  };

  const { content, modelUsed } = await callDubLlmWithCascade(
    systemPrompt,
    JSON.stringify(payload),
    12288,
    scriptGuard(input.targetLanguage),
    { purpose: "translate", llm: input.llm },
  );
  const parsed = extractJsonObject(content);
  const detectedLanguage =
    typeof parsed.detectedLanguage === "string" && parsed.detectedLanguage.trim()
      ? parsed.detectedLanguage.trim().slice(0, 60)
      : input.sourceLanguage === "auto"
        ? "English"
        : getDubLanguageLabel(input.sourceLanguage);
  const slotById = new Map(batch.map((seg) => [seg.id, seg.endSec - seg.startSec]));

  const translations = new Map<string, string>();
  const emotions = new Map<string, { emotion?: string; emoVector?: number[] }>();
  const outSegments = Array.isArray(parsed.segments) ? parsed.segments : [];
  for (const item of outSegments) {
    if (!item || typeof item !== "object") continue;
    const obj = item as { id?: unknown; translatedText?: unknown; emotion?: unknown; intensity?: unknown };
    if (typeof obj.id === "string" && typeof obj.translatedText === "string" && slotById.has(obj.id)) {
      const cleanTxt = clampLineToSlot(
        useIndexTts ? stripMarkupForIndexTts(obj.translatedText) : obj.translatedText.trim(),
        slotById.get(obj.id) ?? 0,
      );
      translations.set(obj.id, cleanTxt);
      if (useIndexTts && typeof obj.emotion === "string") {
        const emo = obj.emotion.trim().toLowerCase().slice(0, 40);
        const intensity = typeof obj.intensity === "number" && Number.isFinite(obj.intensity) ? obj.intensity : 0.55;
        emotions.set(obj.id, {
          emotion: emo,
          emoVector: emotionLabelToVector(emo, intensity),
        });
      }
    }
  }

  return { detectedLanguage, translations, emotions, modelUsed };
}

/**
 * Batch-translate existing/imported timestamped video segments via OpenRouter (Nemotron 3 Ultra)
 * grouped by 30-minute time trips, with Drama 3 expression tags and timing-fit constraints.
 */
export async function translateDubSegments(input: TranslateDubInput): Promise<TranslateDubResult> {
  const nonEmpty = input.segments.filter((s) => s.sourceText.trim().length > 0);
  if (nonEmpty.length === 0) {
    throw badRequest("There are no spoken lines to translate.", "NO_SPEECH");
  }

  const out: DubSegment[] = input.segments.map((seg) => ({ ...seg }));
  let detectedLanguage = input.sourceLanguage === "auto" ? "Auto" : getDubLanguageLabel(input.sourceLanguage);
  let modelUsed = getOpenRouterModels()[0];

  const tripMap = new Map<number, DubSegment[]>();
  for (const seg of nonEmpty) {
    const tripIdx = Math.max(0, Math.floor(seg.startSec / DUB_TRIP_DURATION_SEC));
    const arr = tripMap.get(tripIdx) ?? [];
    arr.push(seg);
    tripMap.set(tripIdx, arr);
  }
  const tripEntries = Array.from(tripMap.entries()).sort((a, b) => a[0] - b[0]);

  for (let t = 0; t < tripEntries.length; t += 1) {
    const [tripBucket, tripSegs] = tripEntries[t];
    const startMin = tripBucket * 30;
    const endMin = startMin + 30;
    input.onTripProgress?.(t, tripEntries.length, `Trip ${t + 1}/${tripEntries.length} (${startMin}m–${endMin}m)`);

    for (let start = 0; start < tripSegs.length; start += SEGMENT_BATCH_SIZE) {
      throwIfCancelled(input.llm?.signal);
      const batch = tripSegs.slice(start, start + SEGMENT_BATCH_SIZE);
      const firstBatchSeg = batch[0];
      const contextBefore = firstBatchSeg
        ? out.filter((s) => s.endSec <= firstBatchSeg.startSec + 0.1).slice(-2)
        : [];
      const res = await translateBatch(batch, contextBefore, input);
      if (t === 0 && start === 0) {
        detectedLanguage = res.detectedLanguage;
        modelUsed = res.modelUsed;
      }

      for (const targetSeg of out) {
        const translated = res.translations.get(targetSeg.id);
        if (translated) {
          targetSeg.translatedText = translated;
        }
        const emoMeta = res.emotions.get(targetSeg.id);
        if (emoMeta?.emotion) {
          targetSeg.emotion = emoMeta.emotion;
          if (emoMeta.emoVector) targetSeg.emoVector = emoMeta.emoVector;
        }
      }
    }
  }

  for (const seg of out) {
    if (!seg.translatedText.trim()) {
      seg.translatedText = seg.sourceText.trim();
    }
  }

  return {
    detectedLanguage,
    segments: out,
    modelUsed,
  };
}

/** The words of a line without its delivery cues, which are not spoken. */
function spokenText(text: string): string {
  return text.replace(/\[[^\]]*\]|<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * How many characters the dubbing voice speaks per second in a language. Measured on English dubs at
 * about 18.5; the table's reading speeds sit about a quarter lower, so they are scaled up to match.
 */
function voiceCharsPerSecond(code: DubTargetLanguageCode): number {
  return targetCharsPerSecond(code) * 1.25;
}

/**
 * Rewrites the lines whose translation is far too long (or far too short) for the time the original
 * took, so the dub keeps the original's length and rhythm without rushing or stalling the voice.
 * Lines that already fit are left exactly as they are.
 */
export async function fitLinesToTime(input: {
  segments: DubSegment[];
  targetLanguage: DubTargetLanguageCode;
  tone: DubTone;
  /** Exact character targets by line id, from measured voice lengths. Only these lines are rewritten. */
  targets?: Map<string, number>;
  glossary?: DubGlossary | null;
  llm?: DubLlmContext;
}): Promise<{ segments: DubSegment[]; changed: number; changedIds: string[] }> {
  const cps = voiceCharsPerSecond(input.targetLanguage);
  const out = input.segments.map((s) => ({ ...s }));
  const changedIds: string[] = [];
  const off = out
    .map((s, i) => {
      const slot = Math.max(0.6, s.endSec - s.startSec);
      const len = spokenText(s.translatedText || "").length;
      const fits = input.targets?.get(s.id) ?? slot * cps;
      return { i, slot, len, fits };
    })
    .filter(({ i, len, fits, slot }) =>
      input.targets
        ? input.targets.has(out[i].id) && len > 0
        : len > 0 && (len > fits * 1.15 || (slot > 1.5 && len < fits * 0.8)),
    );
  if (off.length === 0) return { segments: out, changed: 0, changedIds };

  const label = getDubLanguageLabel(input.targetLanguage);
  const system = [
    `You fit dubbing lines in ${label} to the time the original speaker took.`,
    "For each line, rewrite translatedText to about targetChars spoken characters (within 10%), counted without [cues].",
    "Too long: drop filler and repetition, merge clauses, keep every fact, name and number.",
    "Too short: say the same thing a little more fully and naturally, never invent new content.",
    "Keep the speaker's tone and any [bracketed] delivery cues at the same places. Write natural spoken language.",
    `Every rewritten line must be entirely in ${label}; never switch any part of it to another language.`,
    ...(glossaryRule(input.glossary) ? [glossaryRule(input.glossary)!] : []),
    'Respond ONLY with JSON: {"segments":[{"id":"...","translatedText":"..."}]}',
  ].join("\n");

  let changed = 0;
  for (let start = 0; start < off.length; start += 40) {
    const batch = off.slice(start, start + 40);
    const payload = {
      targetLanguage: label,
      tone: input.tone,
      ...glossaryPayload(input.glossary),
      lines: batch.map(({ i, fits }) => ({
        id: out[i].id,
        sourceText: out[i].sourceText,
        translatedText: out[i].translatedText,
        targetChars: Math.round(input.targets ? fits : fits * 0.95),
      })),
    };
    throwIfCancelled(input.llm?.signal);
    try {
      const { content } = await callDubLlmWithCascade(
        system,
        JSON.stringify(payload),
        8192,
        scriptGuard(input.targetLanguage),
        { purpose: "fit", llm: input.llm },
      );
      const parsed = extractJsonObject(content);
      const rows = Array.isArray(parsed.segments) ? parsed.segments : [];
      for (const row of rows) {
        const item = row as { id?: unknown; translatedText?: unknown };
        if (typeof item.id !== "string" || typeof item.translatedText !== "string") continue;
        const hit = batch.find(({ i }) => out[i].id === item.id);
        if (!hit) continue;
        const next = clampLineToSlot(item.translatedText.trim(), hit.slot);
        const nextLen = spokenText(next).length;
        // Only keep a rewrite that really is closer to the time the line has.
        if (next && Math.abs(nextLen - hit.fits) < Math.abs(hit.len - hit.fits)) {
          out[hit.i].translatedText = next;
          changed += 1;
          changedIds.push(out[hit.i].id);
        }
      }
    } catch (err) {
      if (isDubCancelled(err)) throw err;
      // The lines keep their first translation; the timeline still fits them as well as it can.
    }
  }
  return { segments: out, changed, changedIds };
}
