"use client";

import { useEffect, useRef } from "react";
import { NoteArt } from "./Art";
import { pageBox, type NoteObject, type Page } from "./model";
import { useEditor, type EditorStore } from "./store";

/** A comment: a small sign on the page, and what it says beside it while it is picked. */
export function NoteView({
  store,
  page,
  note,
  selected,
}: {
  store: EditorStore;
  page: Page;
  note: NoteObject;
  selected: boolean;
}) {
  const alone = useEditor(store, (s) => s.view.selection.length === 1);
  const box = useRef<HTMLTextAreaElement>(null);
  const open = selected && alone;
  useEffect(() => {
    if (open && note.text === "") box.current?.focus({ preventScroll: true });
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const whole = pageBox(page);
  const left = note.x - whole.x > whole.w / 2;
  return (
    <span className="group/note relative block" style={{ width: note.w, height: note.h }}>
      <NoteArt color={note.color} size={note.w} />
      {open ? (
        <span
          data-note-panel
          onPointerDown={(event) => event.stopPropagation()}
          className="ped-slip"
          style={{
            background: `color-mix(in srgb, ${note.color} 62%, #fffdf4)`,
            top: 0,
            [left ? "right" : "left"]: `calc(100% + 6px / var(--z))`,
            transform: "scale(calc(1 / var(--z)))",
            transformOrigin: left ? "100% 0" : "0 0",
            cursor: "default",
          }}
        >
          <span
            className="flex items-center gap-2 px-4 pt-2.5"
          >
            <input
              value={note.author}
              aria-label="Who wrote this"
              placeholder="Your name"
              maxLength={60}
              onChange={(event) => {
                store.patch<NoteObject>(note.id, { author: event.target.value }, `author:${note.id}`);
                store.setPrefs({ author: event.target.value });
              }}
              className="h-7 min-w-0 flex-1 border-0 bg-transparent p-0 text-[13.5px] font-medium placeholder:text-ink/70 outline-none focus-visible:outline-none"
            />
            <span className="fb-num shrink-0 text-[12.5px] text-ink/70">
              {new Date(note.date).toLocaleDateString(undefined, { day: "numeric", month: "short" })}
            </span>
          </span>
          <textarea
            ref={box}
            value={note.text}
            aria-label="Comment"
            placeholder="Write a comment"
            rows={4}
            onChange={(event) => store.patch<NoteObject>(note.id, { text: event.target.value }, `note:${note.id}`)}
            className="block w-full resize-y border-0 bg-transparent px-4 pb-4 pt-1.5 text-[14.5px] leading-snug outline-none placeholder:text-ink/60 focus-visible:outline-none"
          />
        </span>
      ) : note.text !== "" ? (
        <span
          role="tooltip"
          className="pointer-events-none absolute z-[9] hidden w-max max-w-[230px] whitespace-pre-wrap rounded-[14px] bg-panel px-4 py-2.5 text-[14px] leading-snug shadow-pop text-ink group-hover/note:block"
          style={{
            top: 0,
            [left ? "right" : "left"]: `calc(100% + 6px / var(--z))`,
            transform: "scale(calc(1 / var(--z)))",
            transformOrigin: left ? "100% 0" : "0 0",
          }}
        >
          {note.author ? <b className="block font-semibold">{note.author}</b> : null}
          {note.text}
        </span>
      ) : null}
    </span>
  );
}
