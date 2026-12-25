/** Turns the visitor's file into something the object can wear: a picture, a name or nine loudness levels. Nothing leaves the page. */
import type { Content } from "./room";

const BARS = 9;

async function picture(file: File): Promise<Content> {
  const image = await createImageBitmap(file, { resizeWidth: 1024, resizeQuality: "high" });
  return { image, name: file.name };
}

async function levels(file: File): Promise<Content> {
  if (file.size > 60e6) return { name: file.name };
  const buffer = await new OfflineAudioContext(1, 1, 22050).decodeAudioData(await file.arrayBuffer());
  const data = buffer.getChannelData(0), step = Math.floor(data.length / BARS), out: number[] = [];
  for (let b = 0; b < BARS; b++) {
    let sum = 0, n = 0;
    for (let i = b * step; i < (b + 1) * step; i += 7) { sum += data[i] * data[i]; n++; }
    out.push(Math.sqrt(sum / Math.max(1, n)));
  }
  const top = Math.max(...out, 1e-4);
  return { levels: out.map((v) => Math.pow(v / top, 0.8)), name: file.name };
}

function frame(file: File): Promise<Content> {
  return new Promise((done, fail) => {
    const url = URL.createObjectURL(file), v = document.createElement("video");
    const end = (c: Content | null) => { window.clearTimeout(timer); URL.revokeObjectURL(url); v.removeAttribute("src"); if (c) done(c); else fail(new Error("no frame")); };
    const timer = window.setTimeout(() => end(null), 4000);
    v.muted = true; v.playsInline = true; v.preload = "auto";
    v.onloadeddata = () => { v.currentTime = Math.min(1, (v.duration || 0) / 4); };
    v.onseeked = () => {
      const c = document.createElement("canvas"); c.width = 1024; c.height = Math.round((1024 * v.videoHeight) / Math.max(1, v.videoWidth)) || 576;
      c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height); end({ image: c, name: file.name });
    };
    v.onerror = () => end(null);
    v.src = url;
  });
}

export async function wear(file: File, kind: "image" | "pdf" | "audio" | "video"): Promise<Content> {
  try {
    if (kind === "image") return await picture(file);
    if (kind === "audio") return await levels(file);
    if (kind === "video") return await frame(file);
  } catch { /* a format this browser cannot open: the object still catches it */ }
  return { name: file.name };
}
