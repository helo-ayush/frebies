"use client";

import { apiFetch } from "./client";

export type BrowserWorkerAuth = {
  url: string;
  token: string;
  expiresAt: number;
};

/**
 * Sends a multipart upload to the media worker. The browser always talks to the worker directly now,
 * so there is no size limit from a web proxy; the other fields are kept for the callers.
 */
export async function submitWorkerMultipartForm({
  workerPath,
  form,
}: {
  workerAuth: BrowserWorkerAuth | null;
  refreshStatusUrl: string;
  onWorkerAuth?: (next: BrowserWorkerAuth | null) => void;
  workerPath: string;
  proxyPath: string;
  form: FormData;
  fileSizeBytes: number;
}): Promise<Response> {
  return apiFetch(workerPath, { method: "POST", body: form });
}
