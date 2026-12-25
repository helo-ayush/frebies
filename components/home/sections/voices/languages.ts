/** Every language the dubbing tool speaks, with its greeting, the shapes a mouth makes saying it, and the gesture that goes with it. */
import { DUB_TARGET_LANGUAGES, type DubTargetLanguageCode } from "@/lib/video/dub-types";

/** a, e, i, o, u: open, wide, narrow, round, small and round. m: lips together. */
export type Gesture = "wave" | "join" | "bow" | "heart" | "open";
export interface Language { code: DubTargetLanguageCode; label: string; native: string; hello: string; mouth: string; gesture: Gesture; rtl: boolean; font: string }

/* Fonts that are already on Windows, Apple and Android devices, for every script. Nothing is downloaded. */
const OWN = "var(--font-host), system-ui, sans-serif";
const FONT: Partial<Record<DubTargetLanguageCode, string>> = {};
const use = (codes: DubTargetLanguageCode[], names: string) => codes.forEach((c) => (FONT[c] = `${names}, system-ui, sans-serif`));
use(["vi", "ru", "uk", "el"], `"Segoe UI", "SF Pro Display", "Helvetica Neue", Roboto, "Noto Sans"`);
use(["hi", "mr"], `"Nirmala UI", "Kohinoor Devanagari", "Noto Sans Devanagari", Mangal`);
use(["bn"], `"Nirmala UI", "Kohinoor Bangla", "Noto Sans Bengali", Vrinda`);
use(["ta"], `"Nirmala UI", "Tamil Sangam MN", "Noto Sans Tamil", Latha`);
use(["te"], `"Nirmala UI", "Kohinoor Telugu", "Noto Sans Telugu", Gautami`);
use(["gu"], `"Nirmala UI", "Kohinoor Gujarati", "Noto Sans Gujarati", Shruti`);
use(["pa"], `"Nirmala UI", "Mukta Mahee", "Gurmukhi MN", "Noto Sans Gurmukhi", Raavi`);
use(["ja"], `"Yu Gothic UI", "Hiragino Sans", "Noto Sans JP", "Noto Sans CJK JP", Meiryo`);
use(["zh"], `"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", "Noto Sans CJK SC"`);
use(["ko"], `"Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans KR", "Noto Sans CJK KR"`);
use(["ar", "ur", "fa"], `"Segoe UI", "SF Arabic", "Geeza Pro", "Noto Sans Arabic", Tahoma`);
use(["he"], `"Segoe UI", "SF Hebrew", "Arial Hebrew", "Noto Sans Hebrew", Arial`);
use(["th"], `"Leelawadee UI", Thonburi, "Noto Sans Thai", Tahoma`);

const RTL = new Set<DubTargetLanguageCode>(["ar", "ur", "fa", "he"]);

/** In the order the ring turns, so that neighbours look nothing like each other. */
const TURNS: [DubTargetLanguageCode, string, string, Gesture][] = [
  ["en", "Hello", "eo", "wave"], ["hi", "नमस्ते", "amae", "join"], ["es", "Hola", "oa", "open"], ["ja", "こんにちは", "oiia", "bow"],
  ["ar", "مرحبا", "maaba", "heart"], ["fr", "Bonjour", "mou", "wave"], ["ko", "안녕하세요", "aeoaeo", "bow"], ["ta", "வணக்கம்", "aaam", "join"],
  ["pt", "Olá", "oa", "open"], ["zh", "你好", "iao", "wave"], ["ru", "Привет", "mie", "wave"], ["bn", "নমস্কার", "omoa", "join"],
  ["it", "Ciao", "iao", "open"], ["te", "నమస్కారం", "amaam", "join"], ["de", "Hallo", "ao", "wave"], ["mr", "नमस्कार", "amaa", "join"],
  ["vi", "Xin chào", "iao", "wave"], ["uk", "Привіт", "mii", "wave"], ["id", "Halo", "ao", "wave"], ["fa", "سلام", "aam", "heart"],
  ["nl", "Hallo", "ao", "open"], ["pa", "ਸਤ ਸ੍ਰੀ ਅਕਾਲ", "aiaa", "join"], ["sv", "Hej", "ei", "wave"], ["ur", "سلام", "aam", "heart"],
  ["pl", "Cześć", "ei", "wave"], ["ro", "Bună", "mua", "open"], ["ms", "Helo", "eo", "heart"], ["cs", "Ahoj", "aoi", "wave"],
  ["hu", "Szia", "ia", "open"], ["no", "Hei", "ai", "wave"], ["tl", "Kumusta", "umua", "wave"], ["da", "Hej", "ai", "wave"],
  ["fi", "Hei", "ei", "open"], ["el", "Γεια σου", "iau", "open"], ["gu", "નમસ્તે", "amae", "join"], ["he", "שלום", "aom", "wave"],
  ["tr", "Merhaba", "meaba", "heart"], ["th", "สวัสดี", "aai", "join"],
];

export const LANGUAGES: Language[] = TURNS.flatMap(([code, hello, mouth, gesture]) => {
  const known = DUB_TARGET_LANGUAGES.find((l) => l.code === code && l.indexttsSupported !== false);
  return known ? [{ code, label: known.label, native: known.nativeName, hello, mouth: mouth.replace(/b/g, "m"), gesture, rtl: RTL.has(code), font: FONT[code] ?? OWN }] : [];
});
export const COUNT = LANGUAGES.length;
export const wrap = (i: number) => ((Math.round(i) % COUNT) + COUNT) % COUNT;

/** The font list as a canvas understands it, with the page's own family filled in. */
export function canvasFont(l: Language, weight: number, size: number) {
  const own = getComputedStyle(document.documentElement).getPropertyValue("--font-host") || getComputedStyle(document.body).getPropertyValue("--font-host");
  return `${weight} ${size}px ${l.font.replace("var(--font-host)", own.trim() || "system-ui")}`;
}
