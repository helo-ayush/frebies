/** Reads a picture from a file into a canvas no larger than `most` pixels on its long side. Null when the browser cannot open it. */
export async function readPicture(file: Blob, most: number): Promise<HTMLCanvasElement | null> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image(); image.src = url; await image.decode(); const w = image.naturalWidth, h = image.naturalHeight; if (!w || !h) return null;
    const k = Math.min(1, most / Math.max(w, h)); const canvas = document.createElement("canvas"); canvas.width = Math.max(1, Math.round(w * k)); canvas.height = Math.max(1, Math.round(h * k)); canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height); return canvas;
  } catch { return null; } finally { URL.revokeObjectURL(url); }
}

/** A plain page with the kind of file written on it, for files that are not pictures. */
export function drawPage(name: string): HTMLCanvasElement {
  const canvas = document.createElement("canvas"); canvas.width = 360; canvas.height = 460; const g = canvas.getContext("2d")!; const ext = (name.split(".").pop() ?? "").slice(0, 4).toUpperCase();
  g.fillStyle = "#fffaf2"; g.fillRect(0, 0, 360, 460); g.fillStyle = "#0f0e11"; g.font = "500 92px system-ui, sans-serif"; g.textAlign = "center"; g.fillText(ext, 180, 236, 320); g.fillStyle = "#d9d2c6"; for (let i = 0; i < 4; i++) g.fillRect(50, 292 + i * 30, i === 3 ? 150 : 260, 11); return canvas;
}

export const encode = (canvas: HTMLCanvasElement, type: string, quality?: number) => new Promise<Blob | null>((done) => canvas.toBlob(done, type, quality));
