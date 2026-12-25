/**
 * The reading team: a few workers that share the lines of a page between them, so a page is ready several
 * times sooner on a computer with several cores. Each worker does one thing at a time; whoever is free takes
 * the next job. Where workers cannot run, the same work is done on the page itself.
 */

import { createPageReader, type Box, type FoundLine, type Frame, type Layout, type Pixels, type Reader } from "./read-page";
import type { FromReader, ToReader } from "./ocr.worker";

type Member = {
  find(page: number): Promise<Layout>;
  line(page: number, frame: Frame, box: Box, careful: boolean): Promise<FoundLine | null>;
  addCareful(reader: Reader): Promise<void>;
  drop(page: number): void;
  close(): void;
};

type Job = { page: number; run: (member: Member) => Promise<void>; fail: (error: unknown) => void };

/** How many readers to run: leaves room for the rest of the computer, and few on phones. */
function teamSize(): number {
  const cores = navigator.hardwareConcurrency || 4;
  const memory = (navigator as { deviceMemory?: number }).deviceMemory ?? 8;
  if (memory <= 2) return 1;
  if (memory <= 4 || window.matchMedia("(pointer: coarse)").matches) return cores >= 6 ? 2 : 1;
  return Math.min(4, Math.max(1, Math.floor(cores / 2)));
}

async function workerMember(finder: ArrayBuffer, quick: Reader, pictures: Map<number, Pixels>): Promise<Member> {
  const worker = new Worker(new URL("./ocr.worker.ts", import.meta.url), { type: "module" });
  const waiting = new Map<number, { resolve: (value: never) => void; reject: (error: unknown) => void }>();
  const has = new Set<number>();
  let next = 1;
  let dead: Error | null = null;
  worker.onmessage = ({ data }: MessageEvent<FromReader>) => {
    const call = waiting.get(data.id);
    waiting.delete(data.id);
    if (!call) return;
    if (data.ok) call.resolve(data.value as never);
    else call.reject(Object.assign(new Error(data.message), { name: data.name }));
  };
  worker.onerror = (event) => {
    event.preventDefault();
    dead = new Error(event.message || "out of memory");
    waiting.forEach((call) => call.reject(dead));
    waiting.clear();
  };
  const ask = <T,>(message: (id: number) => ToReader) =>
    new Promise<T>((resolve, reject) => {
      if (dead) return reject(dead);
      const id = next++;
      waiting.set(id, { resolve, reject });
      worker.postMessage(message(id));
    });
  const show = (page: number) => {
    if (has.has(page)) return;
    const picture = pictures.get(page);
    if (!picture) return;
    has.add(page);
    worker.postMessage({ do: "picture", page, picture } satisfies ToReader);
  };
  try {
    await ask<null>((id) => ({ do: "open", id, finder, quick }));
  } catch (error) {
    worker.terminate();
    throw error;
  }
  return {
    find(page) {
      show(page);
      return ask((id) => ({ do: "find", id, page }));
    },
    line(page, frame, box, careful) {
      show(page);
      return ask((id) => ({ do: "line", id, page, frame, box, careful }));
    },
    addCareful: (reader) => ask((id) => ({ do: "careful", id, reader })),
    drop(page) {
      if (has.delete(page)) worker.postMessage({ do: "drop", page } satisfies ToReader);
    },
    close: () => worker.terminate(),
  };
}

async function pageMember(finder: ArrayBuffer, quick: Reader, pictures: Map<number, Pixels>): Promise<Member> {
  const reader = await createPageReader(finder.slice(0), quick);
  const breathe = () => new Promise((resolve) => setTimeout(resolve, 0));
  return {
    async find(page) {
      await breathe();
      return reader.find(pictures.get(page)!);
    },
    async line(page, frame, box, careful) {
      await breathe();
      return reader.line(pictures.get(page)!, frame, box, careful);
    },
    addCareful: (careful) => reader.addCareful(careful),
    drop: () => undefined,
    close: () => undefined,
  };
}

export type Team = {
  /** Lines of one page, top to bottom, reported as they are read. */
  read(
    page: number,
    picture: Pixels,
    options: {
      /** Boxes to leave alone (text the PDF already has). */
      skip?: (frame: Frame, box: Box) => boolean;
      /** Fetches the sharper reader when a page needs it; leave out when there is none. */
      careful?: () => Promise<Reader>;
      onLine?: (line: FoundLine | null, done: number, total: number) => void;
      signal: AbortSignal;
    },
  ): Promise<FoundLine[]>;
  close(): void;
};

/** Below this the quick reader is guessing: nearly all its mistakes are here. */
const UNSURE = 0.955;

export async function openTeam(finder: ArrayBuffer, quick: Reader): Promise<Team> {
  const pictures = new Map<number, Pixels>();
  const members: Member[] = [];
  const idle: Member[] = [];
  const jobs: Job[] = [];
  let sharp: Promise<Reader> | null = null;
  const knowsCareful = new WeakSet<Member>();
  let closed = false;

  function pump() {
    while (idle.length && jobs.length) {
      const job = jobs.shift()!;
      const member = idle.pop()!;
      job.run(member).catch(job.fail).finally(() => {
        if (closed) return;
        idle.push(member);
        pump();
      });
    }
  }
  /** Earlier pages go first, so results arrive in order. */
  function queue<T>(page: number, work: (member: Member) => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const job: Job = { page, run: async (member) => resolve(await work(member)), fail: reject };
      const at = jobs.findIndex((other) => other.page > page);
      if (at < 0) jobs.push(job);
      else jobs.splice(at, 0, job);
      pump();
    });
  }
  const join = (member: Member) => {
    if (closed) return member.close();
    members.push(member);
    idle.push(member);
    pump();
  };

  try {
    join(await workerMember(finder, quick, pictures));
    // The rest join while the first is already at work.
    for (let extra = teamSize() - 1; extra > 0; extra -= 1) {
      workerMember(finder, quick, pictures).then(join, () => undefined);
    }
  } catch {
    join(await pageMember(finder, quick, pictures));
  }

  return {
    async read(page, picture, { skip, careful, onLine, signal }) {
      pictures.set(page, picture);
      const check = () => signal.throwIfAborted();
      try {
        const { frame, boxes: all } = await queue(page, (member) => (check(), member.find(page)));
        check();
        const boxes = skip ? all.filter((box) => !skip(frame, box)) : all;
        let done = 0;
        const lines = await Promise.all(
          boxes.map((box) =>
            queue(page, async (member) => {
              check();
              const line = await member.line(page, frame, box, false);
              done += 1;
              onLine?.(line, done, boxes.length);
              return line;
            }),
          ),
        );
        check();
        const unsure = boxes.map((_, index) => index).filter((index) => (lines[index]?.sure ?? 0) < UNSURE);
        // One odd line (a logo, a stamp) is not worth fetching the sharper reader for; a poor page is.
        if (careful && unsure.length && (sharp || unsure.length >= Math.max(2, boxes.length * 0.08))) {
          const reader = await (sharp ??= careful()).catch((error: unknown) => {
            sharp = null;
            check();
            if (navigator.onLine) throw error;
            return null;
          });
          check();
          if (reader) {
            await Promise.all(
              unsure.map((index) =>
                queue(page, async (member) => {
                  check();
                  if (!knowsCareful.has(member)) {
                    await member.addCareful(reader);
                    knowsCareful.add(member);
                  }
                  const line = await member.line(page, frame, boxes[index], true);
                  if (line && line.sure > (lines[index]?.sure ?? 0) - 0.05) lines[index] = line;
                }),
              ),
            );
          }
        }
        return lines.filter((line): line is FoundLine => line !== null);
      } finally {
        pictures.delete(page);
        members.forEach((member) => member.drop(page));
      }
    },
    close() {
      closed = true;
      jobs.splice(0).forEach((job) => job.fail(new DOMException("Closed", "AbortError")));
      members.splice(0).forEach((member) => member.close());
    },
  };
}
