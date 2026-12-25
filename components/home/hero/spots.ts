/** The four holes in the headline. No three.js here, so the page can use it before the drawing arrives. */
export type SpotKey = "pages" | "sound" | "film" | "picture";
export interface Spot {
  key: SpotKey; path: string;
  /** What the link says. */
  say: string;
  wall: string; back: string; deep: string;
  /** How much the colour shines by itself, so that the shade in the room stays fresh. */
  glow: number;
  /** Kinds of file that land here. */
  takes: "image" | "pdf" | "audio" | "video";
  /** How far the thing leans out of its hole: top, right, bottom, left, in parts of the hole's height. */
  reach: [number, number, number, number];
}

export const SPOTS: Spot[] = [
  { key: "pages", path: "/document/merge-pdf", say: "Merge PDFs", wall: "#f9b934", back: "#ffcd5c", deep: "#f7ae2a", glow: 0.44, takes: "pdf", reach: [0.1, 0, 0.1, 0] },
  { key: "sound", path: "/audio/trim", say: "Trim audio", wall: "#17705a", back: "#1f8067", deep: "#125a47", glow: 0.2, takes: "audio", reach: [0, 0, 0.12, 0] },
  { key: "film", path: "/video/dubbing", say: "Dub a video", wall: "#f9c8b6", back: "#ffd9ca", deep: "#f8bda9", glow: 0.62, takes: "video", reach: [0, 0.3, 0.02, 0] },
  { key: "picture", path: "/image/compress", say: "Compress a picture", wall: "#f2552c", back: "#fb5f33", deep: "#ec4a1e", glow: 0.2, takes: "image", reach: [0, 0, 0.105, 0.04] },
];

/** Where a hole was found on the page, in pixels from the hero's own corner, corners clockwise from the top left. */
export interface Place { key: SpotKey; x: number; y: number; w: number; h: number; r: [number, number, number, number] }
