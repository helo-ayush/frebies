/** Where everything is, and what scrolling does to it: the coral door lifts and opens wide, shoves the words out of the window, and the box stands behind it. */
import type { Place, SpotKey } from "./spots";

export interface Box { x: number; y: number; w: number; h: number; r: Place["r"] }
export interface View {
  /** 0: the white window. 1: the door has become the box. */
  e: number;
  /** The same for the first part of the way: at 1 the thing in the door stands exactly as the box's own does. */
  k: number;
  /** How much of the box itself shows through the door. */
  show: number;
  door: Box; box: Box;
  /** How far, in pixels, what stands in the lines has been shoved. */
  shift(key: SpotKey): [number, number];
}
export interface Layout {
  places: Place[]; unit: number; door: Box;
  /** The box keeps this much free above and below its objects. */
  top: number; base: number;
  /** Room between the door and the lower end of the window. */
  under: number;
}
export interface Fold { view(): View; layout(): Layout; measure(): void; free(): void }

const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x)), mix = (a: number, b: number, t: number) => a + (b - a) * t, ease = (t: number) => t * t * (3 - 2 * t);
/** How far something is shoved by an edge that is still `gap` away from it: nothing at first, then hand in hand, without a jolt. */
const shove = (gap: number) => (Math.sqrt(gap * gap + 196) - gap) / 2;

/** `run` is longer than `stick` by as much as the movement lasts. When it is not (short windows, less movement), nothing here moves. */
export function createFold(run: HTMLElement, stick: HTMLElement, hero: HTMLElement, holder: HTMLElement, onLayout: (l: Layout) => void): Fold {
  const none: Box = { x: 0, y: 0, w: 1, h: 1, r: [0, 0, 0, 0] };
  /** Things that are shoved together, up or to the left, and how far they reach towards the door. */
  interface Group { up: boolean; els: HTMLElement[]; keys: SpotKey[]; mid: number; end: number; by: number; full: number }
  let from = 0, long = 0, groups: Group[] = [], room = 20, meet = 0.6, wide = 1, raf = 0, last = -1, seen = "", box = none, door = none;
  const low = hero.querySelector<HTMLElement>(".wa-low");
  let now: Layout = { places: [], unit: 100, door: none, top: 60, base: 150, under: 0 };
  const px = (value: number) => `${Math.round(value * 100) / 100}px`;
  const of = (el: Element, home: DOMRect): Box => {
    const b = el.getBoundingClientRect(), css = getComputedStyle(el), most = Math.min(b.width, b.height) / 2;
    const r = [css.borderTopLeftRadius, css.borderTopRightRadius, css.borderBottomRightRadius, css.borderBottomLeftRadius].map((v) => Math.min(most, v.includes("%") ? (parseFloat(v) / 100) * b.width : parseFloat(v) || 0)) as Place["r"];
    return { x: b.left - home.left, y: b.top - home.top, w: b.width, h: b.height, r };
  };
  const shift = (key: SpotKey): [number, number] => { const g = groups.find((q) => q.keys.includes(key)); return !g ? [0, 0] : g.up ? [0, g.by] : [g.by, 0]; };
  const view = (): View => {
    const p = long > 1 ? clamp((window.scrollY - from) / long) : 0, e = mix(p, ease(p), 0.5), k = ease(clamp(e / meet)), side = clamp(e / wide);
    const x = mix(door.x, box.x, side), y = mix(door.y, box.y, k), right = mix(door.x + door.w, box.x + box.w, k), foot = mix(door.y + door.h, box.y + box.h, k);
    // Pushed by the door, and in the end a little further, so that nothing is left standing at the edge of the window.
    const out = ease(clamp((e - 0.5) / 0.5));
    for (const g of groups) { const gap = (g.up ? y : x) - room - g.end, was = (g.up ? door.y : door.x) - room - g.end; g.by = e ? Math.min(0, shove(was) - shove(gap)) - g.full * out : 0; }
    return { e, k, show: long > 1 ? clamp((e - meet + 0.05) / Math.min(0.24, 0.99 - meet)) : 1, box, shift, door: { x, y, w: right - x, h: foot - y, r: door.r.map((r, i) => mix(r, box.r[i], k)) as Place["r"] } };
  };
  const tell = (name: string, value: string) => { if (run.dataset[name] !== value) run.dataset[name] = value; };
  const step = () => {
    raf = 0; if (long <= 1) { tell("menu", window.scrollY - from < innerHeight * 0.4 ? "top" : "page"); return; }
    const v = view(); if (v.e === last) return; last = v.e;
    for (const g of groups) for (const el of g.els) el.style.translate = g.by ? (g.up ? `0 ${px(g.by)}` : `${px(g.by)} 0`) : "";
    const s = run.style, d = v.door; s.setProperty("--dx", px(d.x - door.x)); s.setProperty("--dy", px(d.y - door.y)); s.setProperty("--dw", px(d.w)); s.setProperty("--dh", px(d.h)); s.setProperty("--dr", px(d.r[0])); s.setProperty("--df", px(d.r[2]));
    if (run.dataset.bare === "true") { const [x, y, size] = toy; s.setProperty("--rim", String(1 - v.k)); s.setProperty("--show", String(v.show)); s.setProperty("--bx", px(x * v.k)); s.setProperty("--by", px(y * v.k)); s.setProperty("--bs", String(mix(1, size, v.k))); }
    const whole = v.e >= 0.999;
    // The box is seen through the door only.
    holder.style.opacity = whole ? "" : String(Math.max(0.006, Math.round(v.show * 1000) / 1000));
    // The lower corners stay a hair rounder than the upper ones: four alike are drawn in another way, and the browser would stop to get that ready in the middle of the movement.
    const foot = v.k > 0.98 ? d.r[2] + 0.4 : d.r[2];
    holder.style.clipPath = whole ? "" : `inset(${px(d.y - box.y)} ${px(box.x + box.w - d.x - d.w + holderRight)} ${px(box.y + box.h - d.y - d.h)} ${px(d.x - box.x + holderLeft)} round ${px(d.r[0])} ${px(d.r[0])} ${px(foot)} ${px(foot)})`;
    tell("boxed", whole ? "true" : "false"); tell("away", v.e > 0.012 ? "yes" : "no"); tell("menu", v.e < 0.012 ? "top" : whole ? "page" : "under");
    // It waits just out of sight until it is nearly its turn, so that it is built but not drawn.
    tell("box", v.e > meet * 0.45 ? "soon" : "no");
  };
  let holderLeft = 0, holderRight = 0, dead = false;
  /** Without 3D a picture stands in the door: how far it goes, and how much it grows, to be where the box's own object is. */
  let toy = [0, 0, 1];
  const measure = () => {
    const moving = [...hero.querySelectorAll<HTMLElement>("[data-word], [data-hole], .wa-low")];
    if (low) run.style.setProperty("--low", px(low.offsetHeight));
    moving.forEach((el) => (el.style.translate = "")); ["--dx", "--dy", "--dw", "--dh", "--dr", "--df", "--rim", "--show", "--bx", "--by", "--bs"].forEach((n) => run.style.removeProperty(n)); last = -1;
    const home = hero.getBoundingClientRect(), stickAt = stick.getBoundingClientRect(), f = parseFloat(getComputedStyle(hero.querySelector("h1")!).fontSize); from = run.getBoundingClientRect().top + window.scrollY; long = Math.max(0, run.offsetHeight - stick.offsetHeight);
    const slots = [...hero.querySelectorAll<HTMLElement>("[data-hole]")].filter((el) => el.offsetWidth).map((el) => ({ key: el.dataset.hole as SpotKey, ...of(el, home) }));
    door = slots.find((s) => s.key === "picture") ?? none;
    const panel = holder.firstElementChild as HTMLElement, css = getComputedStyle(panel), top = parseFloat(css.getPropertyValue("--top")) || 60, base = parseFloat(css.getPropertyValue("--base")) || 150;
    box = { x: holder.offsetLeft + panel.offsetLeft, y: holder.offsetTop + panel.offsetTop, w: panel.offsetWidth, h: panel.offsetHeight, r: [22, 22, 22, 22] };
    holderLeft = panel.offsetLeft; holderRight = holder.offsetWidth - panel.offsetLeft - panel.offsetWidth;
    if (long > 1) box.x += stickAt.left - home.left; else { holder.style.opacity = holder.style.clipPath = ""; tell("boxed", "false"); tell("away", "no"); tell("box", "no"); }
    room = f * 0.13; groups = [];
    for (const el of moving) {
      if (!el.offsetWidth || el.dataset.hole === "picture") continue;
      const b = of(el, home), up = b.y + b.h * 0.6 < door.y, mid = b.y + b.h / 2, key = el.dataset.hole as SpotKey | undefined;
      let g = groups.find((q) => q.up === up && (up || Math.abs(q.mid - mid) < f * 0.4)); if (!g) groups.push((g = { up, els: [], keys: [], mid, end: 0, by: 0, full: 0 }));
      g.els.push(el); if (key) g.keys.push(key); g.end = Math.max(g.end, up ? b.y + b.h : b.x + b.w + (key === "film" ? b.h * 0.2 : 0));
    }
    groups.forEach((g) => (g.full = Math.max(0, (g.up ? box.y - 30 : box.x) - room + f * 0.5)));
    // The box's own object reaches 2 m to the left of its middle; the box shows itself once the door is wide enough for it.
    const metre = box.h / Math.max((2.72 * box.h) / (box.h - top - base), (4.25 * box.h) / box.w), edge = box.x + box.w / 2 - 2.05 * metre, stand = hero.querySelector<HTMLElement>(".wa-toy"), need = clamp((door.x - edge) / Math.max(1, door.x - box.x));
    if (stand) { const w = stand.offsetWidth, h = stand.offsetHeight; toy = [box.x + box.w * 0.49 - door.x - stand.offsetLeft - w / 2, box.y + top + (box.h - top - base) / 2 + 0.05 * metre - door.y - stand.offsetTop - h / 2, (2.6 * metre) / Math.max(1, h)]; }
    wide = need > 0.86 ? 0.62 : 1; meet = clamp(need * wide, 0.45, 0.74);
    now = { places: slots, unit: f / 1.72, door, top, base, under: home.height - door.y - door.h };
    step();
    const same = JSON.stringify([now, box, long]); if (same !== seen) { seen = same; onLayout(now); }
  };
  // The box's first pictures make the page wait for the graphics card. It draws them once out of sight, while nobody scrolls, so that the movement has none of that.
  let rehearsal = 0, ready = false;
  const rehearse = () => { if (dead || long <= 1 || last > 0.01) return; tell("box", "soon"); rehearsal = window.setTimeout(() => { if (last <= 0.01) tell("box", "no"); }, 450); };
  const drawing = new MutationObserver(() => { const on = Boolean(holder.querySelector(".is-ready > canvas")); if (on !== ready) { ready = on; window.clearTimeout(rehearsal); if (on) rehearsal = window.setTimeout(rehearse, 350); } });
  drawing.observe(holder, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
  const ask = () => { if (!raf) raf = requestAnimationFrame(step); };
  const sizes = new ResizeObserver(measure);
  sizes.observe(hero); if (low) sizes.observe(low); sizes.observe(run); sizes.observe(holder); hero.querySelectorAll("[data-hole], [data-word]").forEach((el) => sizes.observe(el));
  void document.fonts?.ready.then(() => { if (!dead) measure(); });
  window.addEventListener("scroll", ask, { passive: true });
  const go = (top: number) => window.scrollTo({ top, behavior: "instant" });
  /** Somebody who comes back to this tab gets the old focus again: that is no reason to go anywhere. */
  let left: EventTarget | null = null;
  const leave = (e: FocusEvent) => { left = document.activeElement === e.target ? e.target : null; };
  const same = (e: FocusEvent) => { const yes = e.target === left; left = null; return yes; };
  const byKey = (e: Event) => (e.target as Element).matches(":focus-visible");
  // The keyboard has gone into the box while it is still waiting, or above what is seen of it: go to where it is seen.
  const enter = (e: FocusEvent) => { if (!same(e) && long > 1 && (view().e < 0.999 || (byKey(e) && (e.target as Element).getBoundingClientRect().top < 64))) go(from + long + 2); };
  /** And back to the words from there. A press on a button that is sliding away moves nothing. */
  const back = (e: FocusEvent) => { if (!same(e) && long > 1 && view().e > 0.012 && byKey(e)) go(from); };
  /** Shift and Tab on the tabs: the words have to be there before the browser looks for where to go. */
  const out = (e: KeyboardEvent) => { if (long > 1 && e.key === "Tab" && e.shiftKey && (e.target as Element).matches("[role=tab]")) { go(from); step(); } };
  holder.addEventListener("focusin", enter); hero.addEventListener("focusin", back); holder.addEventListener("focusout", leave); hero.addEventListener("focusout", leave); holder.addEventListener("keydown", out);
  measure();
  return { view, layout: () => now, measure, free() { dead = true; cancelAnimationFrame(raf); window.clearTimeout(rehearsal); drawing.disconnect(); sizes.disconnect(); window.removeEventListener("scroll", ask); holder.removeEventListener("focusin", enter); hero.removeEventListener("focusin", back); holder.removeEventListener("focusout", leave); hero.removeEventListener("focusout", leave); holder.removeEventListener("keydown", out); } };
}
