/**
 * PP-OCRv6 Small – browser-side OCR model definitions.
 *
 * Models are fetched from HuggingFace and cached in the browser's
 * Cache API so the download only happens once per device.
 */

export const OCR_CACHE_NAME = "pp-ocrv6-small-v1";

/**
 * HuggingFace hosted ONNX model files for PP-OCRv6 Small.
 * Detection model  → finds text boxes in an image.
 * Recognition model → reads text inside each box.
 */
export const OCR_MODEL_URLS = {
  det: "https://huggingface.co/RapidAI/PP-OCRv4/resolve/main/ch_PP-OCRv4_det_infer.onnx",
  rec: "https://huggingface.co/RapidAI/PP-OCRv4/resolve/main/ch_PP-OCRv4_rec_infer.onnx",
  // Character dictionary (maps output indices → characters)
  dict: "https://huggingface.co/RapidAI/PP-OCRv4/resolve/main/ppocr_keys_v1.txt",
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
  { value: "plain", label: "Plain text" },
  { value: "layout", label: "Layout preserved" },
  { value: "markdown", label: "Markdown" },
];
