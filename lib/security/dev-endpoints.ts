/**
 * Lets a local test run point an outside API (Deepgram, the dubbing LLMs) at a fake server on this machine,
 * so billing and failure paths can be tested without paying for real calls.
 *
 * Only outside production, and only to http://127.0.0.1 or http://localhost: with NODE_ENV=production the
 * real address is always used, whatever the environment says.
 */
const LOCAL_URL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?(\/[^\s?#]*)?$/i;

export function devEndpoint(envName: string, realUrl: string): string {
  if (process.env.NODE_ENV === "production") return realUrl;
  const raw = (process.env[envName] || "").trim().replace(/\/+$/, "");
  return raw && LOCAL_URL.test(raw) ? raw : realUrl;
}
