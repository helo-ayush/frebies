/**
 * GET /api/document/ocr/model?file=det|rec|dict
 *
 * Server-side proxy for PP-OCR ONNX model files.
 * Fetches from HuggingFace on behalf of the browser, completely avoiding
 * CORS restrictions, then streams the response back.
 *
 * The browser's Cache API stores the result after the first download so
 * subsequent runs never hit this endpoint.
 */

import { NextRequest, NextResponse } from "next/server";

export const dynamic    = "force-dynamic";
export const runtime    = "nodejs";
export const maxDuration = 120; // large binary download

/** Verified HuggingFace URLs for PP-OCRv4 ONNX models (SWHL/RapidOCR repo). */
const MODEL_FILES: Record<string, { url: string; contentType: string }> = {
  det: {
    url: "https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_det_infer.onnx",
    contentType: "application/octet-stream",
  },
  rec: {
    url: "https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_rec_infer.onnx",
    contentType: "application/octet-stream",
  },
  dict: {
    url: "https://huggingface.co/karmueo/PaddleOcr/resolve/main/ppocr_keys_v1.txt",
    contentType: "text/plain",
  },
};

export async function GET(request: NextRequest) {
  const file = request.nextUrl.searchParams.get("file");

  if (!file || !(file in MODEL_FILES)) {
    return NextResponse.json(
      { error: `Unknown model file. Use ?file=det, rec, or dict.` },
      { status: 400 },
    );
  }

  const { url, contentType } = MODEL_FILES[file];

  try {
    const upstream = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; frebies-ocr/1.0)" },
    });

    if (!upstream.ok) {
      return NextResponse.json(
        { error: `Upstream fetch failed: ${upstream.status} ${upstream.statusText}` },
        { status: 502 },
      );
    }

    // Stream the response body back to the browser
    const headers = new Headers({
      "Content-Type": contentType,
      // Allow browser to cache the file response itself
      "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
    });

    const contentLength = upstream.headers.get("content-length");
    if (contentLength) headers.set("Content-Length", contentLength);

    return new NextResponse(upstream.body, { status: 200, headers });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to fetch model file.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
