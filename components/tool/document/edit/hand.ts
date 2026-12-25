/** Moving pages by hand in the strip: copies of the thumbnails hang from the pointer, and the rest makes room. */

export const calmMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Goes a little past where it lands, and comes back. */
const SPRING = "cubic-bezier(0.3, 1.3, 0.5, 1)";

export interface Hand {
  to: (x: number, y: number) => void;
  /** Lays the pages down on this spot, or lets go of them where they are. */
  drop: (spot: DOMRect | null) => Promise<void>;
  away: () => void;
}

/** Picks up `count` pages, the one under the pointer on top. */
export function pickUp(paper: HTMLElement, count: number, x: number, y: number): Hand {
  const box = paper.getBoundingClientRect();
  const w = paper.offsetWidth;
  const h = paper.offsetHeight;
  const grab = { x: box.left + box.width / 2 - x, y: box.top + box.height / 2 - y };
  const hand = document.createElement("div");
  hand.className = "ped-hand";
  hand.setAttribute("aria-hidden", "true");
  hand.style.width = `${w}px`;
  hand.style.height = `${h}px`;
  for (let depth = Math.min(count, 3) - 1; depth > 0; depth -= 1) {
    const under = document.createElement("span");
    under.style.transform = `translate(${depth * 4}px, ${depth * 3}px) rotate(${depth * 3.2}deg)`;
    hand.append(under);
  }
  const top = document.createElement("span");
  const copy = paper.cloneNode(true) as HTMLElement;
  // A copied canvas is empty: its picture goes along by itself.
  const from = paper.querySelectorAll("canvas");
  copy.querySelectorAll("canvas").forEach((canvas, i) => {
    canvas.width = from[i].width;
    canvas.height = from[i].height;
    if (from[i].width > 0) canvas.getContext("2d")?.drawImage(from[i], 0, 0);
  });
  copy.style.boxShadow = "none";
  top.append(copy);
  hand.append(top);
  if (count > 1) {
    const badge = document.createElement("b");
    badge.textContent = String(count);
    hand.append(badge);
  }
  document.body.append(hand);

  const calm = calmMotion();
  const goal = { x: x + grab.x, y: y + grab.y };
  const now = { ...goal, lean: 0, lift: 1 };
  let frame = 0;
  const put = () =>
    (hand.style.transform = `translate(${now.x - w / 2}px, ${now.y - h / 2}px) rotate(${now.lean}deg) scale(${now.lift})`);
  const tick = () => {
    const pull = calm ? 1 : 0.34;
    const side = goal.x - now.x;
    now.x += side * pull;
    now.y += (goal.y - now.y) * pull;
    if (!calm) {
      now.lean += (Math.max(-13, Math.min(13, side * 0.5)) - 2.2 - now.lean) * 0.2;
      now.lift += (1.07 - now.lift) * 0.22;
    }
    put();
    frame = requestAnimationFrame(tick);
  };
  put();
  frame = requestAnimationFrame(tick);
  const away = () => {
    cancelAnimationFrame(frame);
    hand.remove();
  };
  return {
    to: (nextX, nextY) => {
      goal.x = nextX + grab.x;
      goal.y = nextY + grab.y;
    },
    drop: async (spot) => {
      cancelAnimationFrame(frame);
      if (spot && !calm)
        await hand
          .animate({ transform: `translate(${spot.left}px, ${spot.top}px) rotate(0deg) scale(1)` }, { duration: 260, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" })
          .finished.catch(() => undefined);
      hand.remove();
    },
    away,
  };
}

/**
 * Glides the pages of a list from where they were to where they are now, and deals the new ones onto it.
 * `before` remembers the places between calls; `held` are pages the hand brings by itself.
 */
export function settle(cells: HTMLElement[], before: Map<string, number>, held: readonly string[]) {
  const first = before.size === 0;
  const tops = cells.map((cell) => cell.offsetTop);
  const view = cells[0]?.offsetParent;
  const from = view ? view.scrollTop - 300 : 0;
  const to = view ? view.scrollTop + view.clientHeight + 300 : Infinity;
  const calm = calmMotion();
  let dealt = 0;
  cells.forEach((cell, i) => {
    const id = cell.dataset.thumb ?? "";
    const was = before.get(id);
    const top = tops[i];
    before.set(id, top);
    if (calm || held.includes(id)) return;
    const seen = (at: number) => at > from && at < to;
    if (was === undefined) {
      if (!seen(top) || dealt > 9) return;
      const lean = dealt % 2 ? 5 : -5;
      cell.animate(
        [
          { opacity: 0, transform: `translate(-18px, -26px) rotate(${lean}deg) scale(1.06)` },
          { opacity: 1, offset: 0.4 },
          { opacity: 1, transform: "none" },
        ],
        { duration: 520, delay: first ? dealt * 45 : 0, easing: SPRING, fill: "backwards" },
      );
      dealt += 1;
    } else if (was !== top && (seen(was) || seen(top))) {
      const way = Math.max(-420, Math.min(420, was - top));
      cell.animate([{ transform: `translateY(${way}px)` }, { transform: "none" }], { duration: 440, easing: SPRING });
    }
  });
  const now = new Set(cells.map((cell) => cell.dataset.thumb));
  for (const id of [...before.keys()]) if (!now.has(id)) before.delete(id);
}
