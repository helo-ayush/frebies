/** What the OCR studio knows about its readers, and the shape of what they find. */

import type { FoundWord } from "./read-page";

export type OcrMode = "searchable" | "text";

/** One line of text on a page, in points as the page is shown (y runs down). */
export type PageLine = {
  words: FoundWord[];
  /** Bottom left corner of the line as you read it, the direction it runs in, and its height. */
  x: number;
  y: number;
  ux: number;
  uy: number;
  size: number;
  /** The line on the straightened page, used to put lines in reading order. */
  box: [number, number, number, number];
  /** Read from the picture, or already text in the PDF. */
  from: "picture" | "pdf";
};

export type PageResult = {
  lines: PageLine[];
  /** The page already had its text: nothing had to be read. */
  hadText: boolean;
  /** Why the page could not be read. */
  problem?: string;
  /** Average sureness of what was read, 0 to 1. */
  sure: number;
};

const HUB = "https://huggingface.co/PaddlePaddle";

/** Official PaddleOCR models (Apache-2.0), pinned to a commit and checked against their hash. */
type ModelFile = { url: string; sha256: string; bytes: number };

export type ReaderSpec = ModelFile & { letters: string; reach: number };

export const FINDER: ModelFile = {
  url: `${HUB}/PP-OCRv6_tiny_det_onnx/resolve/2ba1506c0380b8f0b03dd142459aac66d4421f6c/inference.onnx`,
  sha256: "193bab7a04fca699a6c82e6abb5b81bdb28177f0abd4062552b04908dafb19f8",
  bytes: 1780590,
};

export const READERS = {
  quick: {
    url: `${HUB}/PP-OCRv6_tiny_rec_onnx/resolve/2612ab37152ae0a677521bae4e1e3d4fb4cf7c30/inference.onnx`,
    sha256: "9ef676d6ed3c88256a2d92c640c44f25b0c40947e111b14b8be8f594091563e6",
    bytes: 4462639,
    letters: "/ocr/quick.json",
    reach: 40,
  },
  careful: {
    url: `${HUB}/PP-OCRv6_small_rec_onnx/resolve/b8f84f0b80c529de40b4fbb3544b84fa7233a513/inference.onnx`,
    sha256: "5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634",
    bytes: 21159378,
    letters: "/ocr/careful.json",
    reach: 40,
  },
  hindi: {
    url: `${HUB}/devanagari_PP-OCRv5_mobile_rec_onnx/resolve/251aec19e36739540d35e2cc943f6aa7503b98e5/inference.onnx`,
    sha256: "cb789212ce96c69d3e74728ae4309d179281d68cb3945d0616b67cafab41c986",
    bytes: 7912311,
    letters: "/ocr/hindi.json",
    reach: 8,
  },
  tamil: {
    url: `${HUB}/ta_PP-OCRv5_mobile_rec_onnx/resolve/0db89798af0d5218fad9ea7ace0557526e9077f1/inference.onnx`,
    sha256: "c6d2b682d2a0ea4cb1fccdba295976f93fd439964d16cdc666cadef531accbee",
    bytes: 7885691,
    letters: "/ocr/tamil.json",
    reach: 8,
  },
  telugu: {
    url: `${HUB}/te_PP-OCRv5_mobile_rec_onnx/resolve/f1197c83430241c58c64b0952b3a80366d04eeba/inference.onnx`,
    sha256: "8238bfc46d4cffe720ed6706e3842802467343497428693ff2bfb4e6b3caa36b",
    bytes: 7898759,
    letters: "/ocr/telugu.json",
    reach: 6,
  },
  korean: {
    url: `${HUB}/korean_PP-OCRv5_mobile_rec_onnx/resolve/5c6f574b8e2230adf4287b33e736d71b9fabd28e/inference.onnx`,
    sha256: "92f0b7785e64fc9090106a241cf4c1eb97472824558272751b88a2a4476d3a08",
    bytes: 13418787,
    letters: "/ocr/korean.json",
    reach: 8,
  },
  russian: {
    url: `${HUB}/cyrillic_PP-OCRv5_mobile_rec_onnx/resolve/2cef88145434beb8afa9dd82d77d799eb1ad7b29/inference.onnx`,
    sha256: "5371ee1ddaa7983cc62d0818d99e982b6804638c85e4f960d59a574094e172e5",
    bytes: 8048799,
    letters: "/ocr/russian.json",
    reach: 8,
  },
} satisfies Record<string, ReaderSpec>;

export type ReaderId = keyof typeof READERS;

/** Languages on offer, each with the reader that knows its letters. All of them read English words too. */
export const LANGUAGES: { label: string; reader: ReaderId }[] = [
  { label: "English", reader: "quick" },
  { label: "Hindi", reader: "hindi" },
  { label: "Marathi", reader: "hindi" },
  { label: "Nepali", reader: "hindi" },
  { label: "Sanskrit", reader: "hindi" },
  { label: "Tamil", reader: "tamil" },
  { label: "Telugu", reader: "telugu" },
  { label: "French", reader: "quick" },
  { label: "German", reader: "quick" },
  { label: "Spanish", reader: "quick" },
  { label: "Portuguese", reader: "quick" },
  { label: "Italian", reader: "quick" },
  { label: "Other European (Latin letters)", reader: "quick" },
  { label: "Russian", reader: "russian" },
  { label: "Chinese", reader: "quick" },
  { label: "Japanese", reader: "careful" },
  { label: "Korean", reader: "korean" },
];

export const CACHE_NAME = "frebies-ocr-v3";
/** Readers earlier versions kept in the browser; removed so they do not take room. */
export const OLD_CACHE_NAMES = ["pp-ocrv6-small-v1", "pp-ocrv6-small-v2"];
