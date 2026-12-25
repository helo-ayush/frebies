"use client";

import { useEffect, useState } from "react";
import { parsePages } from "../engine/decor";
import { useEditor, type EditorStore, type Format, type SaveOptions } from "../store";
import { Choice, Part, Sheet, Tick } from "./Sheet";

export type SaveChoice = {
  format: Format;
  /** Pages from 0. Null for all of them. */
  pages: number[] | null;
  dpi: number;
  options: SaveOptions;
};

const FORMATS: { value: Format; label: string; hint: string }[] = [
  { value: "pdf", label: "PDF", hint: "Just as you see it" },
  { value: "docx", label: "Word", hint: ".docx" },
  { value: "odt", label: "OpenDocument", hint: ".odt" },
  { value: "rtf", label: "Rich text", hint: ".rtf" },
  { value: "pptx", label: "PowerPoint", hint: ".pptx, as slides" },
  { value: "xlsx", label: "Excel", hint: ".xlsx, the tables" },
  { value: "png", label: "PNG", hint: "One per page" },
  { value: "jpg", label: "JPG", hint: "Smaller pictures" },
  { value: "webp", label: "WebP", hint: "Smallest pictures" },
  { value: "html", label: "Web page", hint: ".html" },
  { value: "md", label: "Markdown", hint: ".md" },
  { value: "txt", label: "Plain text", hint: ".txt" },
];

const ALLOW: { key: keyof NonNullable<SaveOptions["protect"]>["allow"]; label: string }[] = [
  { key: "print", label: "Printing" },
  { key: "copy", label: "Copying text" },
  { key: "change", label: "Changing it" },
  { key: "comment", label: "Comments" },
  { key: "fill", label: "Filling in forms" },
];

type Pages = "all" | "here" | "picked" | "list";

/** Which kind of file, which pages, and how. */
export function SaveDialog({
  store,
  open,
  onClose,
  onSave,
}: {
  store: EditorStore;
  open: boolean;
  onClose: () => void;
  onSave: (choice: SaveChoice) => void;
}) {
  const format = useEditor(store, (s) => s.view.format);
  const pages = useEditor(store, (s) => s.doc.pages);
  const marked = useEditor(store, (s) => s.view.marked);
  const current = useEditor(store, (s) => s.view.page);
  const [which, setWhich] = useState<Pages>("all");
  const [list, setList] = useState("");
  const [shrink, setShrink] = useState<"off" | "light" | "medium" | "strong">("off");
  const [flatten, setFlatten] = useState(false);
  const [lock, setLock] = useState(false);
  const [openWord, setOpenWord] = useState("");
  const [owner, setOwner] = useState("");
  const [allow, setAllow] = useState({ print: true, copy: true, change: false, comment: true, fill: true });
  const [dpi, setDpi] = useState("150");

  useEffect(() => {
    if (!open) return;
    setWhich(store.view.marked.length > 1 ? "picked" : "all");
  }, [open, store]);

  const at = Math.max(
    0,
    pages.findIndex((page) => page.id === current),
  );
  const chosen = (): number[] | null => {
    if (which === "here") return [at];
    if (which === "picked") return pages.flatMap((page, i) => (marked.includes(page.id) ? [i] : []));
    if (which === "list") return parsePages(list, pages.length);
    return null;
  };
  const picture = format === "png" || format === "jpg" || format === "webp";
  const count = chosen()?.length ?? pages.length;
  const listBad = which === "list" && count === 0;
  const lockBad = lock && openWord === "" && owner === "";
  const protect: SaveOptions["protect"] =
    format === "pdf" && lock && !lockBad
      ? // Without a word of its own the owner's is the one that opens it.
        { open: openWord || undefined, owner: owner || openWord, allow }
      : undefined;

  return (
    <Sheet
      title="Save as"
      open={open}
      onClose={onClose}
      width={800}
      foot={
        <button
          type="button"
          disabled={listBad || lockBad}
          data-slot="save-as"
          onClick={() => {
            onClose();
            onSave({
              format,
              pages: chosen(),
              dpi: Number(dpi),
              options: {
                flatten: format === "pdf" && flatten ? true : undefined,
                shrink: format === "pdf" && shrink !== "off" ? shrink : undefined,
                protect,
              },
            });
          }}
          className="fb-btn ml-auto !flex !h-11 w-fit min-w-[128px] !px-6 !text-[15px] max-sm:w-full"
        >
          {picture && count > 1
            ? `Save ${count} pictures in a zip`
            : `Save as ${FORMATS.find((item) => item.value === format)?.label ?? ""}`}
        </button>
      }
    >
      <Part>
        <div role="group" aria-label="Kind of file" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {FORMATS.map((item) => (
            <button
              key={item.value}
              type="button"
              aria-pressed={format === item.value}
              data-sound="select"
              onClick={() => store.setView({ format: item.value })}
              className="ped-tile px-4 pb-3 pt-[11px] text-left"
            >
              <span className="block text-[15.5px] font-medium leading-6 tracking-[-0.014em]">{item.label}</span>
              <span className={`block truncate text-[13px] leading-[18px] ${format === item.value ? "text-ink-2" : "text-muted"}`}>{item.hint}</span>
            </button>
          ))}
        </div>
      </Part>
      <Part title="Pages">
        <Choice<Pages>
          label="Which pages"
          value={which}
          onChange={setWhich}
          options={[
            { value: "all", label: `All ${pages.length}` },
            { value: "here", label: `Page ${at + 1}` },
            ...(marked.length > 1 ? [{ value: "picked" as Pages, label: `${marked.length} picked` }] : []),
            { value: "list", label: "Some" },
          ]}
        />
        {which === "list" ? (
          <input
            value={list}
            autoFocus
            aria-label="Pages"
            placeholder={`1-3, 5, ${pages.length}`}
            onChange={(event) => setList(event.target.value)}
            className="ped-field mt-2 max-w-[280px]"
          />
        ) : null}
      </Part>
      {picture ? (
        <Part title="Sharpness">
          <Choice
            label="Sharpness"
            value={dpi}
            onChange={setDpi}
            options={[
              { value: "96", label: "Screen (96 dpi)" },
              { value: "150", label: "Good (150 dpi)" },
              { value: "300", label: "Print (300 dpi)" },
            ]}
          />
        </Part>
      ) : null}
      {format === "pdf" ? (
        <>
          <Part title="File size">
            <Choice
              label="File size"
              value={shrink}
              onChange={setShrink}
              options={[
                { value: "off", label: "Full quality" },
                { value: "light", label: "A bit smaller" },
                { value: "medium", label: "Smaller" },
                { value: "strong", label: "Smallest" },
              ]}
            />
            {shrink === "off" ? null : (
              <p className="mt-2 text-[14px] text-muted">Pictures are made smaller. Text and lines stay sharp.</p>
            )}
          </Part>
          <Part title="Options">
            <Tick checked={flatten} onChange={setFlatten}>
              Make forms part of the page, so answers cannot be changed
            </Tick>
            <Tick checked={lock} onChange={setLock}>
              Lock it with a password
            </Tick>
            {lock ? (
              <div className="ped-in mt-3 border-l-2 border-line-strong pl-5">
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-[14px] text-muted">
                    Password to open it
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={openWord}
                      onChange={(event) => setOpenWord(event.target.value)}
                      className="ped-field mt-2"
                    />
                  </label>
                  <label className="text-[14px] text-muted">
                    Password to change it
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={owner}
                      onChange={(event) => setOwner(event.target.value)}
                      className="ped-field mt-2"
                    />
                  </label>
                </div>
                <p className="mb-1.5 mt-4 text-[14px] text-muted">Allowed without the second password</p>
                <div className="flex flex-wrap gap-x-5">
                  {ALLOW.map(({ key, label }) => (
                    <Tick
                      key={key}
                      checked={allow[key]}
                      onChange={(value) => setAllow((now) => ({ ...now, [key]: value }))}
                    >
                      {label}
                    </Tick>
                  ))}
                </div>
                <p className="mt-2 text-[14px] leading-snug text-muted">
                  Keep it safe: it is not stored, and nobody can open the file without it.
                </p>
              </div>
            ) : null}
          </Part>
        </>
      ) : null}
      {format === "docx" ||
      format === "odt" ||
      format === "rtf" ||
      format === "html" ||
      format === "md" ||
      format === "txt" ? (
        <p className="px-8 pb-7 text-[14px] leading-snug text-muted max-sm:px-5">
          Words, lists, tables and pictures come along as text that flows. Drawings and exact places are kept as far as
          the kind of file allows.
        </p>
      ) : null}
    </Sheet>
  );
}
