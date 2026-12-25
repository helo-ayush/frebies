"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Plus, X } from "lucide-react";
import { Clay } from "@/components/clay/Clay";
import { seamLabel } from "@/components/ui/Seam";
import { jobsFor, roomOfFile, sizeOfFile } from "@/lib/files/jobs";
import { useCarry } from "@/lib/files/useCarry";

/** Files dropped anywhere on the page, or pasted. */
function useAnyFile(take: (files: File[]) => void) {
  const [over, setOver] = useState(false);
  const latest = useRef(take);
  latest.current = take;
  useEffect(() => {
    let depth = 0;
    const has = (event: DragEvent) => [...(event.dataTransfer?.types ?? [])].includes("Files");
    const enter = (event: DragEvent) => { if (has(event)) { depth++; setOver(true); } };
    const leave = (event: DragEvent) => { if (has(event) && --depth <= 0) { depth = 0; setOver(false); } };
    const hold = (event: DragEvent) => { if (has(event)) event.preventDefault(); };
    const drop = (event: DragEvent) => {
      if (!has(event)) return;
      event.preventDefault();
      depth = 0;
      setOver(false);
      latest.current([...(event.dataTransfer?.files ?? [])]);
    };
    const paste = (event: ClipboardEvent) => { const files = [...(event.clipboardData?.files ?? [])]; if (files.length) latest.current(files); };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", hold);
    window.addEventListener("drop", drop);
    window.addEventListener("paste", paste);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", hold);
      window.removeEventListener("drop", drop);
      window.removeEventListener("paste", paste);
    };
  }, []);
  return over;
}

/** Jobs people come for most, one click away. */
const POPULAR: { label: string; path: string }[] = [
  { label: "Photo under 100 KB", path: "/image/compress" },
  { label: "HEIC to JPG", path: "/image/convert" },
  { label: "Merge PDFs", path: "/document/merge-pdf" },
  { label: "Trim an MP3", path: "/audio/trim" },
];

/**
 * The top of the dashboard. Say what you need, or drop any file: the desk then takes the colour of that kind of file
 * and offers what can be done with it. The file waits in this browser until the tool opens (lib/held-file.ts).
 */
export function Desk({ search }: { search: ReactNode }) {
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const { going, stuck, go } = useCarry(files);
  const over = useAnyFile((next) => { if (next.length) setFiles(next); });
  const file = files[0];
  const jobs = useMemo(() => (file ? jobsFor(file) : []), [file]);

  return (
    <section data-clay-area data-light data-room={file ? roomOfFile(file) : "plain"} data-over={over || undefined} className="desk" aria-label="Start here">
      <Clay name="catcher" open={over} job={file ? 1 : 0} lively playable fit={{ base: file ? 0 : 58 }} className="desk-clay" />
      <div className="desk-words" key={file ? "file" : "start"}>
        {file ? (
          <>
            <p className="desk-file">
              <span className="truncate">{files.length > 1 ? `${files.length} files` : file.name}</span>
              <span className="shrink-0">{sizeOfFile(files.reduce((sum, one) => sum + one.size, 0))}</span>
              <button type="button" onClick={() => setFiles([])} aria-label="Put the file away" className="desk-away">
                <X size={16} strokeWidth={2} aria-hidden />
              </button>
            </p>
            <h1 className="app-h1">{jobs.length ? (files.length > 1 ? "What should happen to them?" : "What should happen to it?") : "No tool for this file yet."}</h1>
            {jobs.length ? (
              <div className="mt-6 flex flex-wrap gap-2">
                {jobs.map(({ tool, label }, index) => (
                  <button key={tool.path} type="button" disabled={Boolean(going)} onClick={() => void go(tool)} className={`desk-job ${index === 0 ? "is-first" : ""}`}>
                    {going === tool.path ? "Opening…" : files.length > 1 ? label.replace(/\bit\b/, "them").replace("its text", "their text") : label}
                    {tool.tier === "credits" ? <span className="opacity-70">{seamLabel(tool)}</span> : null}
                  </button>
                ))}
              </div>
            ) : (
              <p className="mt-3 text-[16px] text-[color:var(--on-room-2)]">frebies works with images, PDFs and office files, audio and video.</p>
            )}
            {stuck ? (
              <p role="alert" className="mt-4 text-[15.5px]">
                {stuck.why}{" "}
                <Link href={stuck.tool.path} className="underline underline-offset-4">Open {stuck.tool.name}</Link> and choose it there.
              </p>
            ) : null}
          </>
        ) : (
          <>
            <h1 className="app-h1">{over ? "Let go, I have it." : "What do you need to do?"}</h1>
            <div className="mt-6 max-w-[480px]">{search}</div>
            <p className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-1 text-[14.5px]">
              {POPULAR.map((job) => (
                <Link key={job.path} href={job.path} className="app-underline py-1 text-muted transition-colors hover:text-ink">
                  {job.label}
                </Link>
              ))}
            </p>
          </>
        )}
      </div>
      {file ? null : (
        <button type="button" onClick={() => input.current?.click()} className="desk-pick">
          <Plus size={17} strokeWidth={2} aria-hidden />
          <span>Choose a file<span className="[@media(hover:none)]:hidden">, or drop it anywhere</span></span>
        </button>
      )}
      <input ref={input} type="file" multiple hidden onChange={(event) => { const picked = [...(event.target.files ?? [])]; event.target.value = ""; if (picked.length) setFiles(picked); }} />
    </section>
  );
}
