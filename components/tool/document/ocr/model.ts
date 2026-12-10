/**
 * PP-OCRv6 Small – browser-side OCR model definitions.
 *
 * Models are downloaded straight from Hugging Face (it allows browser downloads) and then cached in the browser's Cache API so the download
 * only ever happens once per device.
 */

export const OCR_CACHE_NAME = "pp-ocrv6-small-v2";

/** Caches written by earlier versions (unpinned files); removed on the next run. */
export const OCR_OLD_CACHE_NAMES = ["pp-ocrv6-small-v1"] as const;

/**
 * Public Hugging Face files; Hugging Face sends the headers that let a browser download them.
 * Each URL is pinned to a repository commit, so the files cannot change under us.
 */
export const OCR_MODEL_URLS = {
  det:  "https://huggingface.co/SWHL/RapidOCR/resolve/1cfba2e90fc938db55889873735088de210cc173/PP-OCRv4/ch_PP-OCRv4_det_infer.onnx",
  rec:  "https://huggingface.co/SWHL/RapidOCR/resolve/1cfba2e90fc938db55889873735088de210cc173/PP-OCRv4/ch_PP-OCRv4_rec_infer.onnx",
  dict: "https://huggingface.co/karmueo/PaddleOcr/resolve/45a826fa18ce63b2bc95a8780c6855ad66a58715/ppocr_keys_v1.txt",
} as const;

/**
 * SHA-256 of each file (the models' are Hugging Face's own LFS ids). A download, or a cached copy,
 * that does not match is thrown away.
 */
export const OCR_MODEL_SHA256: Record<keyof typeof OCR_MODEL_URLS, string> = {
  det: "d2a7720d45a54257208b1e13e36a8479894cb74155a5efe29462512d42f49da9",
  rec: "48fc40f24f6d2a207a2b1091d3437eb3cc3eb6b676dc3ef9c37384005483683b",
  dict: "28b2362ad4ab2dc38769aa72feb535e3a9ddb3fd2a7585a05920e6393b1dc7f7",
};

/** Total approximate compressed download size shown to users. */
export const OCR_MODEL_SIZE_MB = 11;

export type OcrStatus =
  | { phase: "idle" }
  | { phase: "downloading"; progress: number; label: string }
  | { phase: "loading" }
  | { phase: "running"; progress: number }
  | { phase: "done"; text: string; lines: OcrLine[]; skipped?: { page: number; message: string }[] }
  | { phase: "error"; message: string };

export type OcrLine = {
  text: string;
  confidence: number;
  /** Normalised [0-1] bounding box [x0, y0, x1, y1] */
  box: [number, number, number, number];
};

export type OcrSettings = {
  language: string;
  output: "plain" | "layout" | "markdown";
  tables: boolean;
  numbers: boolean;
  pages: string;
};

export const DEFAULT_OCR_SETTINGS: OcrSettings = {
  language: "Auto detect",
  output: "layout",
  tables: true,
  numbers: true,
  pages: "",
};

export const OCR_LANGUAGES = [
  "Auto detect",
  "English",
  "Hindi",
  "English + Hindi",
  "Spanish",
  "French",
  "Chinese",
  "Japanese",
  "Korean",
  "Arabic",
];

export const OCR_OUTPUT_OPTIONS: { value: OcrSettings["output"]; label: string }[] = [
  { value: "plain",  label: "Plain text" },
  { value: "layout", label: "Layout preserved" },
  { value: "markdown", label: "Markdown" },
];
