/** The four rooms: one kind of file, one colour each. No three.js here, so the page can use it before the 3D arrives. */
export interface World { key: "image" | "pdf" | "audio" | "video"; tab: string; line: string; act: string; actOn: string; floor: string; clay: string; lit: string; deep: string; shade: string; ink: string; tools: string[] }

export const WORLDS: World[] = [
  { key: "image", tab: "Images", line: "Make a picture lighter, or turn it into the kind you need.", act: "Squash it", actOn: "Let go", floor: "#f2552c", clay: "#f2552c", lit: "#ff7347", deep: "#e0451c", shade: "#8f1f02", ink: "#140a07", tools: ["/image/compress", "/image/convert", "/image/resize", "/image/to-pdf", "/image/upscaler"] },
  { key: "pdf", tab: "Documents", line: "Pull a page out, or put a whole pile together.", act: "Fan them out", actOn: "Put them back", floor: "#f6b52f", clay: "#f0a91f", lit: "#ffc850", deep: "#eca41a", shade: "#9a5200", ink: "#1a1204", tools: ["/document/merge-pdf", "/document/split-pdf", "/document/edit-pdf", "/document/pdf-to-jpg", "/document/ocr"] },
  { key: "audio", tab: "Audio", line: "Cut a recording, or turn it into text.", act: "Play them", actOn: "Play them", floor: "#125a47", clay: "#1f7a61", lit: "#1d6f59", deep: "#0c4838", shade: "#02211a", ink: "#fff6e8", tools: ["/audio/trim", "/audio/convert", "/audio/speech-to-text", "/audio/text-to-speech", "/audio/vocal-remover"] },
  { key: "video", tab: "Video", line: "One video, spoken in another language.", act: "Next language", actOn: "Next language", floor: "#f6bfab", clay: "#f0a58c", lit: "#ffd6c6", deep: "#efac94", shade: "#a34a2c", ink: "#1f0f0a", tools: ["/video/dubbing"] },
];
