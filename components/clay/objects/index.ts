import type { MakePiece } from "../piece";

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

/** "/image/compress" -> "image-compress": the name of its still picture in public/clay. */
export const stillOf = (name: string) => `/clay/${name.replace(/^\//, "").replace(/\//g, "-")}.webp`;
