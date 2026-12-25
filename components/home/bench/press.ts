/** Encodes pictures for real, away from the page's own thread. Every size shown on the stage comes from here. */

export type Format = "image/jpeg" | "image/png" | "image/webp";
export interface Region { x: number; y: number; w: number; h: number }
export interface Opened { width: number; height: number; view: ImageBitmap }
export interface Made { blob: Blob; type: string; width: number; height: number; view: ImageBitmap | null }
export interface Ask { type: Format; quality: number; region?: Region | null; view?: boolean }

let webp: boolean | undefined;
/** Safari's canvas cannot write WebP and hands back a PNG instead. Ask in the browser only. */
export const writesWebp = () => (webp ??= document.createElement("canvas").toDataURL("image/webp").startsWith("data:image/webp"));

const VIEW = 1400;

const SOURCE = `
let bmp = null, key = "", canvas = null;
const fit = (w, h) => { const k = Math.min(1, ${VIEW} / Math.max(w, h)); return { resizeWidth: Math.max(1, Math.round(w * k)), resizeHeight: Math.max(1, Math.round(h * k)), resizeQuality: "high" }; };
const small = (src, w, h) => Math.max(w, h) > ${VIEW} ? createImageBitmap(src, fit(w, h)) : createImageBitmap(src);
onmessage = async (event) => {
  const m = event.data;
  try {
    if (m.open) {
      const next = await createImageBitmap(m.open);
      if (bmp) bmp.close();
      bmp = next; key = "";
      const view = await small(bmp, bmp.width, bmp.height);
      postMessage({ id: m.id, width: bmp.width, height: bmp.height, view }, [view]);
      return;
    }
    const a = m.ask, r = a.region || { x: 0, y: 0, w: bmp.width, h: bmp.height };
    const flat = a.type === "image/jpeg", now = [r.x, r.y, r.w, r.h, flat].join();
    if (key !== now) {
      canvas = new OffscreenCanvas(r.w, r.h);
      const c = canvas.getContext("2d", { alpha: !flat });
      if (flat) { c.fillStyle = "#fff"; c.fillRect(0, 0, r.w, r.h); }
      c.drawImage(bmp, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
      key = now;
    }
    const blob = await canvas.convertToBlob({ type: a.type, quality: a.quality });
    const view = a.view ? await small(blob, r.w, r.h) : null;
    postMessage({ id: m.id, blob, type: blob.type, width: r.w, height: r.h, view }, view ? [view] : []);
  } catch (error) { postMessage({ id: m.id, error: String(error && error.message || error) }); }
};`;

type Reply = { id: number; error?: string } & Partial<Opened & Made>;

export class Press {
  private worker: Worker | null = null;
  private url = "";
  private id = 0;
  private waiting = new Map<number, { ok(value: Reply): void; no(reason: Error): void }>();
  private bmp: ImageBitmap | null = null;

  constructor() {
    if (typeof OffscreenCanvas === "undefined" || !("convertToBlob" in OffscreenCanvas.prototype)) return;
    this.url = URL.createObjectURL(new Blob([SOURCE], { type: "text/javascript" }));
    this.worker = new Worker(this.url);
    this.worker.onmessage = (event: MessageEvent<Reply>) => {
      const job = this.waiting.get(event.data.id);
      this.waiting.delete(event.data.id);
      if (event.data.error) job?.no(new Error(event.data.error));
      else job?.ok(event.data);
    };
  }

  private send(message: object) {
    return new Promise<Reply>((ok, no) => {
      this.id += 1;
      this.waiting.set(this.id, { ok, no });
      this.worker!.postMessage({ id: this.id, ...message });
    });
  }

  async open(blob: Blob): Promise<Opened> {
    if (this.worker) return (await this.send({ open: blob })) as unknown as Opened;
    this.bmp?.close();
    this.bmp = await createImageBitmap(blob);
    return { width: this.bmp.width, height: this.bmp.height, view: await createImageBitmap(this.bmp) };
  }

  async make(ask: Ask): Promise<Made> {
    if (this.worker) return (await this.send({ ask })) as unknown as Made;
    const bmp = this.bmp!;
    const r = ask.region ?? { x: 0, y: 0, w: bmp.width, h: bmp.height };
    const canvas = document.createElement("canvas");
    canvas.width = r.w;
    canvas.height = r.h;
    const c = canvas.getContext("2d")!;
    if (ask.type === "image/jpeg") { c.fillStyle = "#fff"; c.fillRect(0, 0, r.w, r.h); }
    c.drawImage(bmp, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
    const blob = await new Promise<Blob>((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error("encode"))), ask.type, ask.quality));
    return { blob, type: blob.type, width: r.w, height: r.h, view: ask.view ? await createImageBitmap(blob) : null };
  }

  close() {
    this.worker?.terminate();
    if (this.url) URL.revokeObjectURL(this.url);
    this.bmp?.close();
    this.waiting.clear();
  }
}
