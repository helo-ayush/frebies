"use client";

import { useRef, type KeyboardEvent, type PointerEvent } from "react";

const TOP = 1.5;
const clamp = (value: number) => Math.min(TOP, Math.max(0, value));

/**
 * A mixer's fader: a slot with a fat knob, standing beside its track (lying under it on phones). Drag it, press the slot, or use the
 * arrow keys; it catches softly at 100 % and a double click brings it back there.
 */
export function Fader({ label, value, dim, onChange }: { label: string; value: number; dim: boolean; onChange: (value: number) => void }) {
  const slot = useRef<HTMLDivElement>(null);
  const grip = useRef<{ from: number; at: number } | null>(null);
  const share = value / TOP;

  /** Where the pointer is along the slot, 0 to 1, whichever way the fader lies. */
  function along(event: PointerEvent) {
    const box = slot.current!.getBoundingClientRect();
    return box.height > box.width ? (box.bottom - event.clientY) / box.height : (event.clientX - box.left) / box.width;
  }
  function put(next: number) {
    const loud = clamp(next * TOP);
    onChange(Math.abs(loud - 1) < 0.035 ? 1 : Math.round(loud * 100) / 100);
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const at = along(event);
    // Taken by the knob it keeps its distance to the finger; pressed elsewhere the knob comes over.
    const onKnob = event.target instanceof Element && Boolean(event.target.closest(".mix-knob"));
    grip.current = { at, from: onKnob ? share : at };
    slot.current?.setAttribute("data-held", "");
    if (!onKnob) put(at);
  }
  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (grip.current) put(grip.current.from + along(event) - grip.current.at);
  }
  function letGo() {
    grip.current = null;
    slot.current?.removeAttribute("data-held");
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 0.2 : 0.05;
    if (event.key === "ArrowUp" || event.key === "ArrowRight") onChange(clamp(Math.round((value + step) * 100) / 100));
    else if (event.key === "ArrowDown" || event.key === "ArrowLeft") onChange(clamp(Math.round((value - step) * 100) / 100));
    else if (event.key === "Home") onChange(0);
    else if (event.key === "End") onChange(TOP);
    else return;
    event.preventDefault();
  }

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={`${label} volume`}
      aria-valuemin={0}
      aria-valuemax={150}
      aria-valuenow={Math.round(value * 100)}
      aria-valuetext={`${Math.round(value * 100)}%`}
      title="Double-click for 100%"
      data-dim={dim || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={letGo}
      onPointerCancel={letGo}
      onDoubleClick={() => onChange(1)}
      onKeyDown={onKeyDown}
      className="mix-fader"
    >
      <div ref={slot} className="mix-slot" style={{ ["--at" as string]: share }}>
        <span aria-hidden className="mix-level" />
        <span aria-hidden className="mix-notch" />
        <span aria-hidden className="mix-knob" />
      </div>
    </div>
  );
}
