/**
 * Consent to copy a voice. A run that copies someone's voice (Text to Speech with an uploaded or recorded
 * voice clip; a dub that clones a speaker from the video or from a sample) runs only when the request carries
 * `voiceConsent: true`: the person confirmed they have the right to use that voice. Otherwise the answer is
 * 400 VOICE_CONSENT_REQUIRED, before any credits are held, anything is stored or anything outside is called.
 *
 * The record kept is the time of that confirmation alone (`voiceConsentAt`, ISO 8601): on the job's saved
 * state, its stored result and its credit hold's meta. Nothing else about the person is kept for it. A retry
 * keeps the first run's consent; a line re-voice reuses the voices of a dub that had it.
 */
import { badRequest } from "./errors";

export const VOICE_CONSENT_REQUIRED = "VOICE_CONSENT_REQUIRED";

export const voiceConsentRequired = () =>
  badRequest("Please confirm you have the right to use this voice, then try again.", VOICE_CONSENT_REQUIRED);

/** A consent time as this server writes it (ISO 8601, UTC). */
export function isConsentTime(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value) && Number.isFinite(Date.parse(value));
}

/**
 * For a request that copies a voice: its consent time (now) when it carries `voiceConsent: true`, else the
 * 400 VOICE_CONSENT_REQUIRED.
 */
export function requireVoiceConsent(flag: unknown, now = Date.now()): string {
  if (flag !== true) throw voiceConsentRequired();
  return new Date(now).toISOString();
}
