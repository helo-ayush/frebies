"use client";

import { apiFetch, withIdempotencyKey, withMaxCredits } from "./client";

/**
 * Sends a multipart upload that starts a job to the media worker (the browser talks to it directly, as
 * the signed-in user). Pass the click's Idempotency-Key so a resent request still starts one job, and the
 * price the page showed (`maxCredits`, 0 for a run shown as free) so the worker never charges more.
 * The studios build their requests with lib/worker/paid-requests.ts.
 */
export async function submitWorkerMultipartForm({
  workerPath,
  form,
  idempotencyKey,
  maxCredits,
  signal,
}: {
  workerPath: string;
  form: FormData;
  idempotencyKey?: string;
  maxCredits: number;
  signal?: AbortSignal;
}): Promise<Response> {
  const init: RequestInit = { method: "POST", body: form, signal };
  const keyed = idempotencyKey ? withIdempotencyKey(init, idempotencyKey) : init;
  return apiFetch(workerPath, withMaxCredits(keyed, Number.isFinite(maxCredits) && maxCredits > 0 ? Math.ceil(maxCredits) : 0));
}
