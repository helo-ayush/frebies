import { useRef, type PointerEvent, type RefObject } from "react";
import type { Tiles } from "./engine";

/** Push with the cursor, press, or grab and turn. Sideways drags on a phone turn it; up and down still scrolls. */
export function useHand(engine: RefObject<Tiles | null>, panel: RefObject<HTMLElement | null>, canvas: RefObject<HTMLCanvasElement | null>) {
  const drag = useRef<{ id: number; x: number; y: number; far: boolean } | null>(null);
  const local = (e: PointerEvent) => { const r = panel.current!.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] as const; };
  const move = (e: PointerEvent) => {
    const t = engine.current; if (!t) return; const [x, y] = local(e), d = drag.current;
    if (!d && (e.target as HTMLElement).closest("button, a, label")) { t.point(null); return; } /* busy with a word, not with the object */
    if (e.pointerType === "mouse" || d) t.point(x, y, e.pointerType !== "mouse");
    if (d) { const dx = e.clientX - d.x; if (!d.far && Math.abs(dx) > 7) { d.far = true; t.hold(false); t.grab(true); try { canvas.current?.setPointerCapture(d.id); } catch { /* the finger already left */ } } if (d.far) t.turnBy(dx * 0.0092); }
    if (canvas.current) canvas.current.style.cursor = d?.far ? "grabbing" : t.over(x, y) ? "grab" : "";
  };
  const down = (e: PointerEvent) => { const t = engine.current; if (!t || e.button) return; const [x, y] = local(e); if (!t.over(x, y)) return; drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, far: false }; t.point(x, y, e.pointerType !== "mouse"); t.hold(true); };
  const up = (e: PointerEvent) => { const t = engine.current, d = drag.current; drag.current = null; if (!t || !d) return; t.hold(false); if (d.far) t.grab(false); else if (e.type === "pointerup") t.poke(t.world.hand.x, t.world.hand.y, 1.15); if (e.pointerType !== "mouse") t.point(null); };
  return { panel: { onPointerMove: move, onPointerLeave: () => { if (!drag.current) engine.current?.point(null); } }, canvas: { onPointerDown: down, onPointerUp: up, onPointerCancel: up } };
}
