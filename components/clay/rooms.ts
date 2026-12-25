/** Which colour room a page or a tool stands in. The colours are in app/app-theme.css under [data-room]. */
export type Room = "image" | "document" | "audio" | "video" | "plain";

export function roomOf(path: string): Room {
  const kind = path.split("/").filter(Boolean)[0];
  return kind === "image" || kind === "document" || kind === "audio" || kind === "video" ? kind : "plain";
}
