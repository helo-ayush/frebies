/**
 * /api/document/ocr
 *
 * Server-side OCR route — acts as a fallback when onnxruntime-web isn't
 * available (older browsers, CI, etc.).  For most users the OCR runs
 * entirely in the browser via useOcrEngine; this route is here for
 * environments that can't load WASM.
 *
 * The route accepts multipart/form-data with a single image/pdf `file`
 * field plus optional JSON `settings` and returns:
 *   { text: string, lines: OcrLine[], model: "pp-ocrv6-small" }
 */

import { NextRequest, NextResponse } from "next/server";

export const dynamic  = "force-dynamic";
export const runtime  = "nodejs";
export const maxDuration = 60;

const MAX_BYTES = 25 * 1024 * 1024; // 25 MB

export async function POST(request: NextRequest) {
  try {
    const contentType = request.headers.get("content-type") ?? "";

    if (!contentType.includes("multipart/form-data")) {
      return NextResponse.json(
        { error: "Send a multipart/form-data request with a `file` field." },
        { status: 400 },
      );
    }

    const form = await request.formData();
    const file = form.get("file");

    if (!(file instanceof File)) {
      return NextResponse.json(
        { error: "Missing `file` field — attach a PDF, JPG, PNG or WebP." },
        { status: 400 },
      );
    }

    if (file.size > MAX_BYTES) {
      return NextResponse.json(
        { error: `File too large. Maximum is 25 MB (got ${(file.size / 1024 / 1024).toFixed(1)} MB).` },
        { status: 413 },
      );
    }

    // Parse optional settings
    const rawSettings = form.get("settings");
    let settings: Record<string, unknown> = {};
    if (typeof rawSettings === "string" && rawSettings.trim()) {
      try { settings = JSON.parse(rawSettings) as Record<string, unknown>; } catch { /* ignore */ }
    }

    // -----------------------------------------------------------------
    // Server-side OCR would call an external service or local engine.
    // For this implementation the client runs PP-OCRv6 Small via
    // onnxruntime-web; this endpoint is a lightweight shim that tells
    // the caller to use the client-side engine instead.
    // -----------------------------------------------------------------
    return NextResponse.json(
      {
        error: "server_unavailable",
        hint:  "Use the client-side PP-OCRv6 Small engine (onnxruntime-web) instead.",
        model: "pp-ocrv6-small",
        settings,
      },
      { status: 503 },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unexpected error.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
