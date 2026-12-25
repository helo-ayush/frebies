"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { X } from "lucide-react";
import { Clay } from "@/components/clay/Clay";
import { StudioFrame, StudioStage } from "@/components/tool/kit";
import { seamLabel } from "@/components/ui/Seam";
import { useHeldFile } from "@/components/tool/paid/useHeldFile";
import { jobsFor, kindOfFile, sizeOfFile } from "@/lib/files/jobs";
import { useCarry } from "@/lib/files/useCarry";
import "./remove-background.css";

/** What a picture can be used for today, as long as nobody has dropped one. */
const TODAY: [path: string, label: string][] = [
  ["/image/resize", "Resize or crop"],
  ["/image/compress", "Make it smaller"],
  ["/image/convert", "Change the format"],
  ["/image/to-pdf", "Put it in a PDF"],
];

/**
 * The Background Remover does not work yet, and this page says so. The clay object shows what it will do, and a file
 * that is dropped here anyway is not lost: it can go on to a tool that works today.
 */
export function RemoveBackgroundStudio(_props: { maxSizeMB?: number }) {
  const [files, setFiles] = useState<File[]>([]);
  const [over, setOver] = useState(false);
  const { going, stuck, go } = useCarry(files);
  /** The plant is out of its picture. */
  const [out, setOut] = useState(false);
  const file = files[0];
  const jobs = useMemo(() => (file ? jobsFor(file) : []), [file]);
  const isPicture = file ? kindOfFile(file) === "image" : true;
  useHeldFile(file ?? null, (held, _settings, more) => setFiles([held, ...more]));

  // It steps out once by itself; after that a click sends it back in and out.
  useEffect(() => {
    const timer = window.setTimeout(() => setOut(true), 1500);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      const pasted = [...(event.clipboardData?.files ?? [])];
      if (pasted.length) setFiles(pasted);
    };
    window.addEventListener("paste", paste);
    return () => window.removeEventListener("paste", paste);
  }, []);

  // The object stands beside the words, or above them where there is no room beside.
  const room = useRef<HTMLDivElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState({ top: 24, base: 24 });
  useEffect(() => {
    const [box, text] = [room.current, words.current];
    if (!box || !text) return;
    const measure = () => setFit(text.offsetWidth < box.offsetWidth * 0.7 ? { top: 24, base: 24 } : { top: 14, base: text.offsetHeight + 4 });
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(text);
    return () => observer.disconnect();
  }, []);

  const carries = (event: DragEvent) => [...event.dataTransfer.types].includes("Files");

  return (
    <StudioFrame id="remove-background" label="Background Remover" gridClassName="grid lg:px-3 lg:pb-3">
      <StudioStage flush className="rb-stage">
        <div
          ref={room}
          data-room="image"
          data-clay-area
          className="rb-room"
          onClick={(event) => {
            if (!(event.target as Element).closest("a, button, p, h2")) setOut((was) => !was);
          }}
          onDragOver={(event) => {
            if (!carries(event)) return;
            event.preventDefault();
            setOver(true);
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
          }}
          onDrop={(event) => {
            if (!carries(event)) return;
            event.preventDefault();
            setOver(false);
            const dropped = [...event.dataTransfer.files];
            if (dropped.length) setFiles(dropped);
          }}
        >
          <Clay name="/image/remove-background" job={out && !over ? 1 : 0} open={over} lively playable fit={fit} />
          <div ref={words} key={file ? "file" : "start"} className="rb-words" aria-live="polite">
            {file ? (
              <>
                <p className="rb-file">
                  <span className="truncate">{files.length > 1 ? `${files.length} files` : file.name}</span>
                  <span className="shrink-0">{sizeOfFile(files.reduce((sum, one) => sum + one.size, 0))}</span>
                  <button type="button" onClick={() => setFiles([])} aria-label="Put the file away">
                    <X size={17} strokeWidth={1.9} aria-hidden />
                  </button>
                </p>
                <h2 className="app-h1">{!isPicture ? "That is not a picture." : files.length > 1 ? "I can’t cut them out yet." : "I can’t cut it out yet."}</h2>
                <p className="rb-line">{jobs.length ? "This I can do today:" : "There is no tool for this kind of file yet."}</p>
                {jobs.length ? (
                  <div className="rb-jobs">
                    {jobs.map(({ tool, label }) => (
                      <button key={tool.path} type="button" disabled={Boolean(going)} onClick={() => void go(tool)} className="desk-job">
                        {going === tool.path ? "Opening…" : files.length > 1 ? label.replace(/\bit\b/, "them").replace("its text", "their text") : label}
                        {tool.tier === "credits" ? <span className="opacity-70">{seamLabel(tool)}</span> : null}
                      </button>
                    ))}
                  </div>
                ) : null}
                {stuck ? (
                  <p role="alert" className="rb-line">
                    {stuck.why}{" "}
                    <Link href={stuck.tool.path} className="underline underline-offset-4">Open {stuck.tool.name}</Link> and choose it there.
                  </p>
                ) : null}
              </>
            ) : (
              <>
                <h2 className="app-h1">{over ? "Not yet. But let go, I have other tools." : "Not ready yet."}</h2>
                <p className="rb-line">This tool will lift the subject out of a picture. These already work:</p>
                <div className="rb-jobs">
                  {TODAY.map(([path, label]) => (
                    <Link key={path} href={path} className="desk-job">
                      {label}
                    </Link>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      </StudioStage>
    </StudioFrame>
  );
}
