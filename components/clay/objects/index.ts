import type { MakePiece } from "../piece";
import shapes from "./stills.json";

/** Every object by name: a tool's path, or one of the extra names. Each family is its own download. */
const FAMILY: Record<string, () => Promise<Record<string, MakePiece>>> = {
  image: () => import("./image").then((m) => m.pieces),
  document: () => import("./document").then((m) => m.pieces),
  audio: () => import("./audio").then((m) => m.pieces),
  video: () => import("./video").then((m) => m.pieces),
  extra: () => import("./extra").then((m) => m.pieces),
};

const familyOf = (name: string) => (name.startsWith("/") ? name.split("/")[1] : "extra");

export async function loadPiece(name: string): Promise<MakePiece> {
  const pieces = await FAMILY[familyOf(name)]();
  const make = pieces[name];
  if (!make) throw new Error(`No clay object called ${name}`);
  return make;
}

const fileOf = (name: string) => name.replace(/^\//, "").replace(/\//g, "-");
/** "/image/compress" -> "image-compress": the name of its still picture in public/clay. */
export const stillOf = (name: string) => `/clay/${fileOf(name)}.webp`;
/** Width by height of the space an object needs. With it the still picture lands exactly where the live object will stand. */
export const shapeOf = (name: string) => (shapes as Record<string, number>)[fileOf(name)] ?? 1.4;
