"use client";

import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAuthSession } from "@/components/auth/AuthContext";
import { LogoMark } from "@/components/brand/Wordmark";
import { categories, creditLabel, tools, toolsForCategory, type Tool } from "@/lib/registry/tools";
import "./next.css";

const live = tools.filter((tool) => tool.status === "live");
export const liveCount = live.length;
export const freeCount = live.filter((tool) => tool.tier === "free").length;
export const toolAt = (path: string): Tool => tools.find((tool) => tool.path === path)!;

/* ---------- The file a visitor brings ---------- */

type Kind = "image" | "pdf" | "audio" | "video";
const NEXT: Record<Kind, string[]> = {
  image: ["/image/compress", "/image/convert", "/image/resize", "/image/to-pdf", "/image/upscaler"],
  pdf: ["/document/edit-pdf", "/document/merge-pdf", "/document/split-pdf", "/document/pdf-to-jpg", "/document/ocr"],
  audio: ["/audio/trim", "/audio/convert", "/audio/speech-to-text", "/audio/vocal-remover"],
  video: ["/video/dubbing"],
};

export function kindOf(file: File): Kind | null {
  const name = file.name.toLowerCase();
  if (file.type === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  if (file.type.startsWith("image/") || /\.(heic|heif|avif|tiff?|ico)$/.test(name)) return "image";
  if (file.type.startsWith("audio/") || /\.(mp3|wav|m4a|ogg|flac|aac)$/.test(name)) return "audio";
  if (file.type.startsWith("video/") || /\.(mp4|mov|webm|mkv)$/.test(name)) return "video";
  return null;
}

export const sizeOf = (bytes: number) =>
  bytes < 1000 * 1000 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`;

interface Job { file: File | null; kind: Kind | null; over: boolean; choose(): void; take(file: File | undefined): void; clear(): void }
const JobContext = createContext<Job | null>(null);
/** The file the visitor dropped anywhere on the page or picked with a button. */
export const useJob = () => useContext(JobContext)!;

function JobProvider({ children }: { children: ReactNode }) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [over, setOver] = useState(false);
  const take = useCallback((next: File | undefined) => { if (next) setFile(next); }, []);
  useEffect(() => {
    let depth = 0;
    const has = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes("Files");
    const enter = (event: DragEvent) => { if (has(event)) { depth += 1; setOver(true); } };
    const leave = (event: DragEvent) => { if (has(event)) { depth = Math.max(0, depth - 1); if (!depth) setOver(false); } };
    const hover = (event: DragEvent) => { if (has(event)) event.preventDefault(); };
    const drop = (event: DragEvent) => { if (!has(event)) return; event.preventDefault(); depth = 0; setOver(false); take(event.dataTransfer?.files[0]); };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", hover);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", hover);
      window.removeEventListener("drop", drop);
    };
  }, [take]);
  const job = useMemo<Job>(() => ({ file, kind: file ? kindOf(file) : null, over, choose: () => input.current?.click(), take, clear: () => setFile(null) }), [file, over, take]);
  return (
    <JobContext.Provider value={job}>
      {children}
      <input ref={input} type="file" hidden onChange={(event) => { take(event.target.files?.[0]); event.target.value = ""; }} />
    </JobContext.Provider>
  );
}

/** "photo.heic, 3.1 MB" and the tools that can take it. Shows only once there is a file. */
export function JobCard({ className = "" }: { className?: string }) {
  const { file, kind, clear } = useJob();
  if (!file) return null;
  return (
    <div className={`ld-job ${className}`} role="status">
      <span className="min-w-0 max-w-[34ch] truncate font-medium">{file.name}</span>
      <span className="ld-mute mr-1">{sizeOf(file.size)}</span>
      {kind ? (
        NEXT[kind].map((path) => (
          <Link key={path} href={path}>
            {toolAt(path).shortName ?? toolAt(path).name}
          </Link>
        ))
      ) : (
        <span className="ld-mute">No tool for this kind of file yet.</span>
      )}
      <button type="button" className="ld-mute cursor-pointer px-3 text-[14px] hover:text-[var(--ld-ink)]" onClick={clear}>
        Clear
      </button>
    </div>
  );
}

/* ---------- Menu ---------- */

function Menu() {
  const { isSignedIn } = useAuthSession();
  const [stuck, setStuck] = useState(false);
  const [open, setOpen] = useState(false);
  const wait = useRef<number | undefined>(undefined);
  useEffect(() => {
    const onScroll = () => setStuck(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  const enter = () => { window.clearTimeout(wait.current); setOpen(true); };
  const leave = () => { window.clearTimeout(wait.current); wait.current = window.setTimeout(() => setOpen(false), 160); };
  return (
    <header className={`ld-nav ${stuck || open ? "is-stuck" : ""}`}>
      <div className="ld-wrap ld-nav-row">
        <Link href="/" aria-label="frebies home" className="flex items-center gap-2.5 text-[var(--ld-ink)] no-underline" style={{ ["--fb-ink" as string]: "#0f0e11", ["--fb-coral" as string]: "#f2552c" }}>
          <LogoMark size={22} />
          <span className="text-[18px] font-semibold tracking-[-0.03em]">frebies</span>
        </Link>
        <nav aria-label="Main navigation" className="ld-only-wide flex items-center gap-7">
          <button type="button" className="ld-link" aria-expanded={open} aria-controls="ld-tools" onClick={() => setOpen((v) => !v)} onPointerEnter={(e) => e.pointerType === "mouse" && enter()} onPointerLeave={(e) => e.pointerType === "mouse" && leave()}>
            Tools
          </button>
          <Link href="/pricing" className="ld-link">Pricing</Link>
          <a href="#faq" className="ld-link">Questions</a>
        </nav>
        <div className="ml-auto flex items-center gap-2.5">
          {!isSignedIn && <Link href="/sign-in" className="ld-btn is-quiet is-small ld-only-wide">Log in</Link>}
          <Link href="/dashboard" className="ld-btn is-small">Open the tools</Link>
          <button type="button" className="ld-btn is-quiet is-small ld-only-phone" aria-expanded={open} aria-controls="ld-tools" onClick={() => setOpen((v) => !v)}>
            {open ? "Close" : "Menu"}
          </button>
        </div>
      </div>
      {open && (
        <div id="ld-tools" className="ld-tray max-h-[80svh] overflow-y-auto" onPointerEnter={(e) => e.pointerType === "mouse" && enter()} onPointerLeave={(e) => e.pointerType === "mouse" && leave()}>
          <div className="ld-wrap ld-tray-grid max-md:!grid-cols-2">
            {categories.map((category) => (
              <div key={category.slug}>
                <p className="ld-mute mb-1.5 text-[13.5px]">{category.name}</p>
                {toolsForCategory(category.slug).map((tool) => (
                  <Link key={tool.path} href={tool.path}>
                    {tool.name}
                    <span className="ld-mute text-[13px]">{tool.status === "soon" ? "Soon" : tool.tier === "free" ? "Free" : creditLabel(tool, true)}</span>
                  </Link>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </header>
  );
}

/* ---------- Page frame ---------- */

/** Heading on the left, a short line on the right, buttons under it: how every section opens. */
export function Opening({ title, text, children, as = "h2" }: { title: ReactNode; text: ReactNode; children?: ReactNode; as?: "h1" | "h2" }) {
  const Tag = as;
  return (
    <div className="grid items-end gap-x-10 gap-y-5 md:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
      <div>
        <Tag className={as === "h1" ? "ld-h1" : "ld-h2"}>{title}</Tag>
        {children ? <div className="mt-6 flex flex-wrap gap-2.5">{children}</div> : null}
      </div>
      <p className="ld-lead md:justify-self-end">{text}</p>
    </div>
  );
}

function Hero({ children }: { children: ReactNode }) {
  const job = useJob();
  return (
    <section className="ld-wrap pb-[clamp(56px,8vw,110px)] pt-[clamp(28px,4.6vw,64px)]" aria-label="Introduction">
      <Opening
        as="h1"
        title={<>Every tool you need,<br />mostly free.</>}
        text={<>{liveCount} tools for images, PDFs, audio and video. The {freeCount} free ones run right in your browser, so your files never leave your device.</>}
      >
        <Link href="/dashboard" className="ld-btn">Open the tools</Link>
        <button type="button" className="ld-btn is-quiet" onClick={job.choose}>Choose a file</button>
      </Opening>
      <div className="mt-[clamp(26px,3.4vw,44px)]">{children}</div>
    </section>
  );
}

export function NextPage({ stage, images }: { stage: ReactNode; images: ReactNode }) {
  return (
    <JobProvider>
      <div className="ld">
        <Menu />
        <main>
          <Hero>{stage}</Hero>
          {images}
        </main>
      </div>
    </JobProvider>
  );
}
