"use client";

import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useAuthSession } from "@/components/auth/AuthContext";
import { BalanceBadge } from "@/components/billing/BalanceBadge";
import { LogoMark } from "@/components/brand/Wordmark";
import { jobsFor } from "@/lib/files/jobs";
import { useCarry } from "@/lib/files/useCarry";
import { categories, creditLabel, tools, toolsForCategory, type Tool } from "@/lib/registry/tools";
import "./home.css";

const live = tools.filter((tool) => tool.status === "live");
export const liveCount = live.length;
export const freeCount = live.filter((tool) => tool.tier === "free").length;
export const toolAt = (path: string): Tool => tools.find((tool) => tool.path === path)!;

/* ---------- The file a visitor brings ---------- */

type Kind = "image" | "pdf" | "audio" | "video";

/** What the clay objects can do something with. What the tools take is decided in lib/files/jobs. */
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

interface Job {
  /** The first of them, for the objects on the page. */
  file: File | null; files: File[]; kind: Kind | null; over: boolean;
  choose(): void; clear(): void;
  /** A card with the tools for it came on screen or left it. */
  see(card: string, on: boolean): void;
}
const JobContext = createContext<Job | null>(null);
/** The file the visitor dropped anywhere on the page or picked with a button. */
export const useJob = () => useContext(JobContext)!;

export function JobProvider({ children }: { children: ReactNode }) {
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [over, setOver] = useState(false);
  const take = useCallback((next: FileList | null | undefined) => { if (next?.length) setFiles([...next]); }, []);
  const cards = useRef(new Set<string>());
  const [seen, setSeen] = useState(false);
  const see = useCallback((card: string, on: boolean) => { if (on) cards.current.add(card); else cards.current.delete(card); setSeen(cards.current.size > 0); }, []);
  useEffect(() => {
    let depth = 0;
    const has = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes("Files");
    const enter = (event: DragEvent) => { if (has(event)) { depth += 1; setOver(true); } };
    const leave = (event: DragEvent) => { if (has(event)) { depth = Math.max(0, depth - 1); if (!depth) setOver(false); } };
    const hover = (event: DragEvent) => { if (has(event)) event.preventDefault(); };
    const drop = (event: DragEvent) => { if (!has(event)) return; event.preventDefault(); depth = 0; setOver(false); take(event.dataTransfer?.files); };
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
  const job = useMemo<Job>(() => {
    const file = files[0] ?? null;
    return { file, files, kind: file ? kindOf(file) : null, over, choose: () => input.current?.click(), clear: () => setFiles([]), see };
  }, [files, over, see]);
  return (
    <JobContext.Provider value={job}>
      {children}
      {files.length > 0 && !seen ? <div className="ld ld-afloat"><JobCard afloat /></div> : null}
      <input ref={input} type="file" multiple hidden onChange={(event) => { take(event.target.files); event.target.value = ""; }} />
    </JobContext.Provider>
  );
}

/** "photo.heic, 3.1 MB" and the tools that can take it, file included. Shows only once there is a file. `afloat`: the one at the foot of the window, for the parts of the page without a card of their own. */
export function JobCard({ className = "", afloat = false }: { className?: string; afloat?: boolean }) {
  const { file, files, clear, see } = useJob();
  const id = useId(), card = useRef<HTMLDivElement>(null);
  const { going, stuck, go } = useCarry(files);
  const jobs = useMemo(() => (file ? jobsFor(file) : []), [file]);
  const there = Boolean(file) && !afloat;
  // Half out of the window, this one waits for its turn: the one afloat stands in, and two of them never show at once.
  const [here, setHere] = useState(afloat);
  useEffect(() => {
    if (!there || !card.current) return;
    const io = new IntersectionObserver((entries) => { const on = entries[entries.length - 1].isIntersecting; setHere(on); see(id, on); }, { threshold: 0.5 });
    io.observe(card.current);
    return () => { io.disconnect(); see(id, false); };
  }, [there, id, see]);
  if (!file) return null;
  return (
    <div ref={card} className={`ld-job ${className}`} data-here={here} role="status">
      <span className="min-w-0 max-w-[34ch] truncate font-medium">{files.length > 1 ? `${files.length} files` : file.name}</span>
      <span className="ld-mute mr-1">{sizeOf(files.reduce((sum, one) => sum + one.size, 0))}</span>
      {stuck ? (
        <>
          <span>{stuck.why} Choose it there:</span>
          <Link href={stuck.tool.path}>Open {stuck.tool.shortName ?? stuck.tool.name}</Link>
        </>
      ) : jobs.length ? (
        // Not links: the file goes along, and a new tab would open the tool without it.
        jobs.map(({ tool }) => (
          <button key={tool.path} type="button" className="ld-job-go" disabled={Boolean(going)} onClick={() => void go(tool)}>
            {going === tool.path ? "Opening…" : tool.shortName ?? tool.name}
          </button>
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

export function Menu({ home = true }: { home?: boolean }) {
  const { isSignedIn } = useAuthSession();
  const [stuck, setStuck] = useState(false);
  const [open, setOpen] = useState(false);
  const wait = useRef<number | undefined>(undefined);
  const header = useRef<HTMLElement>(null), openedAt = useRef(0);
  useEffect(() => {
    const onScroll = () => setStuck(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // The focus goes back to the button the menu came from, not to the top of the page.
      if (header.current?.querySelector("#ld-tools")?.contains(document.activeElement)) {
        [...header.current.querySelectorAll<HTMLElement>("[aria-controls='ld-tools']")].find((button) => button.offsetParent)?.focus();
      }
      setOpen(false);
    };
    const onDown = (event: PointerEvent) => { if (!header.current?.contains(event.target as Node)) setOpen(false); };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("pointerdown", onDown); };
  }, [open]);
  const enter = () => { window.clearTimeout(wait.current); if (!open) openedAt.current = performance.now(); setOpen(true); };
  const leave = () => { window.clearTimeout(wait.current); wait.current = window.setTimeout(() => setOpen(false), 160); };
  return (
    <header ref={header} className={`ld-nav ${stuck || open ? "is-stuck" : ""}`}>
      <div className="ld-wrap ld-nav-row">
        <Link href="/" aria-label="frebies home" className="flex items-center gap-2.5 text-[var(--ld-ink)] no-underline" style={{ ["--fb-ink" as string]: "#0f0e11", ["--fb-coral" as string]: "#f2552c" }}>
          <LogoMark size={22} />
          <span className="text-[18px] font-semibold tracking-[-0.03em]">frebies</span>
        </Link>
        <nav aria-label="Main navigation" className="ld-only-wide flex items-center gap-7">
          <button type="button" className="ld-link" aria-expanded={open} aria-controls="ld-tools" onClick={() => { if (!open || performance.now() - openedAt.current > 400) setOpen(!open); }} onPointerEnter={(e) => e.pointerType === "mouse" && enter()} onPointerLeave={(e) => e.pointerType === "mouse" && leave()}>
            Tools
          </button>
          <Link href="/pricing" className="ld-link">Pricing</Link>
          <a href={home ? "#faq" : "/#faq"} className="ld-link">Questions</a>
        </nav>
        <div className="ml-auto flex items-center gap-2.5">
          {isSignedIn ? <BalanceBadge size="lg" className="max-sm:hidden" /> : <Link href="/sign-in" className="ld-btn is-quiet is-small ld-only-wide">Log in</Link>}
          <Link href="/dashboard" className="ld-btn is-small">Open the tools</Link>
          <button type="button" className="ld-btn is-quiet is-small ld-only-phone" aria-expanded={open} aria-controls="ld-tools" onClick={() => setOpen((v) => !v)}>
            {open ? "Close" : "Menu"}
          </button>
        </div>
      </div>
      {open && (
        <div id="ld-tools" className="ld-tray max-h-[80svh] overflow-y-auto" onPointerEnter={(e) => e.pointerType === "mouse" && enter()} onPointerLeave={(e) => e.pointerType === "mouse" && leave()}>
          <div className="ld-wrap ld-only-phone ld-tray-more">
            {isSignedIn ? <Link href="/account">Your credits</Link> : <Link href="/sign-in">Log in</Link>}
            <Link href="/pricing">Pricing</Link>
            <a href={home ? "#faq" : "/#faq"} onClick={() => setOpen(false)}>Questions</a>
          </div>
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

