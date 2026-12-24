"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, BookMarked, Heading, IndentDecrease, IndentIncrease, Plus, Trash2 } from "lucide-react";
import { makeMarks, readMarks } from "../bookmarks";
import { uid, type Mark, type Meta } from "../model";
import { useEditor, type EditorStore } from "../store";
import { QUIET } from "../ui";
import { Part, Sheet } from "./Sheet";

// ---------------------------------------------------------------- title, author

const NO_META: Meta = { title: "", author: "", subject: "", keywords: "" };

export function PropertiesDialog({ store, open, onClose }: { store: EditorStore; open: boolean; onClose: () => void }) {
  const [meta, setMeta] = useState<Meta>(NO_META);
  useEffect(() => {
    if (!open) return;
    if (store.doc.meta) {
      setMeta(store.doc.meta);
      return;
    }
    setMeta(NO_META);
    const source = store.sources.get(store.primary ?? "");
    if (!source) return;
    let off = false;
    void source.pdf
      .getMetadata()
      .then(({ info }) => {
        const own = info as Record<string, unknown>;
        const text = (key: string) => (typeof own[key] === "string" ? (own[key] as string) : "");
        if (!off)
          setMeta({
            title: text("Title"),
            author: text("Author"),
            subject: text("Subject"),
            keywords: text("Keywords"),
          });
      })
      .catch(() => undefined);
    return () => {
      off = true;
    };
  }, [open, store]);
  const field = (key: keyof Meta, label: string, hint?: string) => (
    <label className="block pb-4 last:pb-0">
      <span className="mb-2 block text-[13.5px] font-semibold">{label}</span>
      <input
        value={meta[key]}
        placeholder={hint}
        maxLength={400}
        onChange={(event) => setMeta((now) => ({ ...now, [key]: event.target.value }))}
        className="fb-input"
      />
    </label>
  );
  return (
    <Sheet
      title="About this file"
      open={open}
      onClose={onClose}
      width={520}
      foot={
        <button
          type="button"
          onClick={() => {
            store.commit((doc) => ({ ...doc, meta }));
            onClose();
          }}
          className="fb-btn ml-auto !flex w-fit min-w-[112px]"
        >
          Keep
        </button>
      }
    >
      <Part>
        {field("title", "Title")}
        {field("author", "Author")}
        {field("subject", "Subject")}
        {field("keywords", "Keywords", "first, second, third")}
      </Part>
    </Sheet>
  );
}

// ---------------------------------------------------------------- bookmarks

export function BookmarksDialog({ store, open, onClose }: { store: EditorStore; open: boolean; onClose: () => void }) {
  const doc = useEditor(store, (s) => s.doc);
  const here = useEditor(store, (s) => s.here);
  const [busy, setBusy] = useState(false);
  const list = doc.outline ?? [];

  useEffect(() => {
    if (!open || store.doc.outline) return;
    let off = false;
    setBusy(true);
    void readMarks(store).then((marks) => {
      if (off) return;
      setBusy(false);
      // Looking at them is not a change.
      store.silent((now) => (now.outline ? now : { ...now, outline: marks }));
    });
    return () => {
      off = true;
    };
  }, [open, store]);

  const set = (next: Mark[], key: string | null = null) => store.commit((now) => ({ ...now, outline: next }), key);
  const patch = (id: string, change: Partial<Mark>, key: string | null = null) =>
    set(
      list.map((mark) => (mark.id === id ? { ...mark, ...change } : mark)),
      key,
    );
  const move = (index: number, by: 1 | -1) => {
    const next = [...list];
    const [mark] = next.splice(index, 1);
    next.splice(index + by, 0, mark);
    set(next);
  };
  const numberOf = (id: string) => doc.pages.findIndex((page) => page.id === id) + 1;
  const tiny =
    "grid h-8 w-8 shrink-0 place-items-center rounded-md text-muted transition-colors hover:bg-active hover:text-ink disabled:pointer-events-none disabled:opacity-30";

  return (
    <Sheet
      title="Bookmarks"
      open={open}
      onClose={onClose}
      width={620}
      foot={
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              if (!here) return;
              const at = numberOf(here.id);
              const index = list.findIndex((mark) => numberOf(mark.page) > at);
              const mark: Mark = { id: uid("m"), title: `Page ${at}`, page: here.id, y: null, level: 0 };
              set(index < 0 ? [...list, mark] : [...list.slice(0, index), mark, ...list.slice(index)]);
            }}
            className={QUIET}
          >
            <Plus size={16} strokeWidth={1.9} className="text-muted" aria-hidden />
            Add this page
          </button>
          <button
            type="button"
            onClick={() => {
              setBusy(true);
              void makeMarks(store).then((marks) => {
                setBusy(false);
                if (marks.length > 0) set(marks);
                else store.say("No headings were found.");
              });
            }}
            className={QUIET}
          >
            <Heading size={16} strokeWidth={1.9} className="text-muted" aria-hidden />
            Make them from the headings
          </button>
        </div>
      }
    >
      {busy ? (
        <p className="px-6 pb-8 pt-1 text-[13.5px] text-muted">Looking for them…</p>
      ) : list.length === 0 ? (
        <div className="grid justify-items-center gap-3 px-6 pb-10 pt-6 text-center">
          <span className="grid h-11 w-11 place-items-center rounded-lg bg-hover">
            <BookMarked size={20} strokeWidth={1.9} aria-hidden />
          </span>
          <p className="max-w-[320px] text-[13.5px] leading-snug text-muted">
            No bookmarks yet. Readers show them beside the pages, to jump to a chapter.
          </p>
        </div>
      ) : (
        <ol>
          {list.map((mark, i) => (
            <li
              key={mark.id}
              className="flex items-center gap-0.5 py-0.5 pr-4 transition-colors hover:bg-hover"
              style={{ paddingLeft: 16 + mark.level * 22 }}
            >
              <input
                value={mark.title}
                aria-label="Bookmark"
                maxLength={200}
                onChange={(event) => patch(mark.id, { title: event.target.value }, `mark:${mark.id}`)}
                className="h-9 min-w-0 flex-1 truncate rounded-md border border-transparent bg-transparent px-2 text-[13.5px] outline-none hover:border-line-strong focus:border-ink focus:bg-raised focus-visible:outline-none"
              />
              <label className="fb-num flex items-center gap-1 text-[13px] text-muted">
                p.
                <input
                  inputMode="numeric"
                  value={String(numberOf(mark.page))}
                  aria-label="Page"
                  onChange={(event) => {
                    const page = doc.pages[Number.parseInt(event.target.value, 10) - 1];
                    if (page) patch(mark.id, { page: page.id, y: null });
                  }}
                  className="h-8 w-10 rounded-md border border-line-strong bg-raised px-1.5 text-right text-[13px] outline-none focus:border-ink focus-visible:outline-none"
                />
              </label>
              <button
                type="button"
                aria-label="Higher level"
                title="Higher level"
                disabled={mark.level === 0}
                onClick={() => patch(mark.id, { level: mark.level - 1 })}
                className={tiny}
              >
                <IndentDecrease size={15} aria-hidden />
              </button>
              <button
                type="button"
                aria-label="Under the one above"
                title="Under the one above"
                disabled={i === 0 || mark.level > list[i - 1].level}
                onClick={() => patch(mark.id, { level: mark.level + 1 })}
                className={tiny}
              >
                <IndentIncrease size={15} aria-hidden />
              </button>
              <button
                type="button"
                aria-label="Up"
                title="Up"
                disabled={i === 0}
                onClick={() => move(i, -1)}
                className={tiny}
              >
                <ArrowUp size={15} aria-hidden />
              </button>
              <button
                type="button"
                aria-label="Down"
                title="Down"
                disabled={i === list.length - 1}
                onClick={() => move(i, 1)}
                className={tiny}
              >
                <ArrowDown size={15} aria-hidden />
              </button>
              <button
                type="button"
                aria-label="Remove"
                title="Remove"
                onClick={() => set(list.filter((item) => item.id !== mark.id))}
                className={`${tiny} hover:!bg-danger-soft hover:!text-danger`}
              >
                <Trash2 size={15} aria-hidden />
              </button>
            </li>
          ))}
        </ol>
      )}
    </Sheet>
  );
}

// ---------------------------------------------------------------- shortcuts

const KEYS: { title: string; rows: [string, string][] }[] = [
  {
    title: "Anywhere",
    rows: [
      ["Ctrl Z / Ctrl Y", "Undo / redo"],
      ["Ctrl S", "Save, in the kind of file last saved"],
      ["Ctrl F", "Find and replace"],
      ["Ctrl P", "Print"],
      ["Ctrl O", "Open another file"],
      ["Ctrl + wheel", "Zoom"],
      ["Esc", "Leave what you are doing"],
      ["?", "This list"],
    ],
  },
  {
    title: "Picking and moving",
    rows: [
      ["Click a text", "Pick it, to move or restyle it"],
      ["Click it again, double-click, Enter", "Type in it"],
      ["Double-click on paper", "Type there"],
      ["Double-click on a line or shape", "Pick the whole drawing"],
      ["Drag across a table", "Pick its cells, even in a PDF"],
      ["Double-click a table cell", "Type in the cell"],
      ["Drag over the page", "Pick everything inside"],
      ["Shift + click", "Add to what is picked"],
      ["Arrow keys", "Move by 1 pt, with Shift by 10"],
      ["Alt + drag", "Drag away a copy"],
      ["Ctrl C / X / V / D", "Copy / cut / paste / duplicate"],
      ["Ctrl G / Ctrl Shift G", "Group / ungroup"],
      ["Ctrl ] / Ctrl [", "Forward / backward"],
      ["Delete", "Delete"],
    ],
  },
  {
    title: "Typing",
    rows: [
      ["1. then space", "Numbered list (also 1) (1) a. A. i. I.)"],
      ["- or * then space", "Bullets ([] gives boxes)"],
      ["Tab / Shift Tab", "One level in / out"],
      ["Enter twice", "End the list"],
      ["Shift Enter", "New line in the same paragraph"],
      ["Ctrl B / I / U", "Bold / italic / underline"],
      ["Ctrl Shift X", "Strike through"],
      ["Ctrl Shift L / E / R / J", "Left / centre / right / justify"],
      ["Ctrl Shift 7 / 8", "Numbers / bullets"],
      ["Ctrl . / Ctrl ,", "Superscript / subscript"],
      ["Ctrl Shift > / <", "Larger / smaller"],
      ["Ctrl K", "Link"],
      ["Ctrl \\", "Clear the formatting"],
      ["-> (c) (r) (tm) 1/2", "→ © ® ™ ½"],
    ],
  },
  {
    title: "Tables",
    rows: [
      ["Tab / Shift Tab", "Next cell / cell before (a new row at the end)"],
      ["Arrow keys", "Cell to cell"],
      ["Drag over cells", "Pick them"],
      ["Delete", "Empty the picked cells"],
      ["Shift + drag a line", "The table grows instead of the next column shrinking"],
    ],
  },
  {
    title: "Tools",
    rows: [
      ["V", "Edit"],
      ["T", "Text"],
      ["P", "Pen"],
      ["H", "Highlight"],
      ["W", "Erase"],
      ["L", "Line"],
      ["R", "Rectangle"],
      ["O", "Ellipse"],
      ["N", "Comment"],
    ],
  },
];

const CAP = /^(Ctrl|Shift|Alt|Esc|Tab|Enter|Delete|[A-Z0-9?.,\\[\]<>])$/;

/** Keys as small caps; anything done with the mouse or typed stays in words. */
function Keys({ text }: { text: string }) {
  const ways = text.split(" / ").map((way) => way.split(" "));
  if (!ways.every((way) => way.every((part) => CAP.test(part))))
    return <span className="fb-num text-[12.5px] font-medium">{text}</span>;
  return (
    <span className="flex items-center gap-1">
      {ways.map((way, i) => (
        <span key={i} className="flex items-center gap-1">
          {i > 0 ? <span className="text-[12px] text-faint">/</span> : null}
          {way.map((part) => (
            <kbd
              key={part}
              className="grid h-[22px] min-w-[22px] place-items-center rounded-[6px] border border-line bg-hover px-1.5 font-sans text-[12px] font-medium leading-none"
            >
              {part}
            </kbd>
          ))}
        </span>
      ))}
    </span>
  );
}

export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Sheet title="Keyboard shortcuts" open={open} onClose={onClose} width={840}>
      <div className="sm:columns-2 sm:gap-0">
        {KEYS.map(({ title, rows }) => (
          <div key={title} className="break-inside-avoid px-6 pb-7 pt-1">
            <p className="mb-1 text-[13.5px] font-semibold">{title}</p>
            <dl>
              {rows.map(([key, what]) => (
                <div
                  key={key}
                  className="flex min-h-[32px] flex-row-reverse items-center justify-between gap-4 border-b border-line-soft py-[5px] text-[13px] last:border-b-0"
                >
                  <dt className="shrink-0 text-right">
                    <Keys text={key} />
                  </dt>
                  <dd className="min-w-0 leading-snug text-muted">{what}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </Sheet>
  );
}

// ---------------------------------------------------------------- password

export function PasswordDialog({ store }: { store: EditorStore }) {
  const asking = useEditor(store, (s) => s.asking);
  const [password, setPassword] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setPassword("");
    if (asking) requestAnimationFrame(() => input.current?.focus());
  }, [asking]);
  return (
    <Sheet title="Password" open={asking !== null} onClose={() => store.answer(null)} width={460}>
      {asking ? (
        <form
          className="px-6 pb-6 pt-1"
          onSubmit={(event) => {
            event.preventDefault();
            if (password !== "") store.answer(password);
          }}
        >
          <p className="text-[13.5px] leading-normal">
            {asking.why === "open"
              ? `${asking.file} is locked. Its password opens it here.`
              : `${asking.file} can be read, but its owner locked changes. The owner’s password is needed to edit it.`}
          </p>
          <input
            ref={input}
            type="password"
            autoComplete="off"
            value={password}
            aria-label="Password of the file"
            onChange={(event) => setPassword(event.target.value)}
            className="fb-input mt-4"
          />
          {asking.wrong ? (
            <p role="alert" className="mt-2 text-[13.5px] text-danger">
              That is not the right password.
            </p>
          ) : null}
          <p className="mt-2 text-[12.5px] text-faint">The file stays in your browser, and so does the password.</p>
          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => store.answer(null)}
              className={QUIET}
            >
              Cancel
            </button>
            <button type="submit" disabled={password === ""} className="fb-btn min-w-[112px]">
              Open
            </button>
          </div>
        </form>
      ) : null}
    </Sheet>
  );
}
