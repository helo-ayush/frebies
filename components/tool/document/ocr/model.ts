/**
 * PP-OCRv6 Small – browser-side OCR model definitions.
 *
 * Models are downloaded straight from Hugging Face (it allows browser downloads) and then cached in the browser's Cache API so the download
 * only ever happens once per device.
 */

export const OCR_CACHE_NAME = "pp-ocrv6-small-v1";

/** Public Hugging Face files; Hugging Face sends the headers that let a browser download them. */
export const OCR_MODEL_URLS = {
  det:  "https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_det_infer.onnx",
  rec:  "https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_rec_infer.onnx",
  dict: "https://huggingface.co/karmueo/PaddleOcr/resolve/main/ppocr_keys_v1.txt",
} as const;

/** Total approximate compressed download size shown to users. */
export const OCR_MODEL_SIZE_MB = 11;

export type OcrStatus =
  | { phase: "idle" }
  | { phase: "downloading"; progress: number; label: string }
  | { phase: "loading" }
  | { phase: "running"; progress: number }
  | { phase: "done"; text: string; lines: OcrLine[] }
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
