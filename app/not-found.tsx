import Link from "next/link";
import { AudioLines, ChevronRight, FileText, Image as ImageIcon, LayoutGrid, Video, type LucideIcon } from "lucide-react";
import { AuthBrand } from "@/components/auth/AuthBrand";
import { AppTheme } from "@/components/shell/AppTheme";
import { categories } from "@/lib/registry/tools";
import { NotFoundSearch } from "./not-found-search";

const ICONS: Record<string, LucideIcon> = { image: ImageIcon, document: FileText, audio: AudioLines, video: Video };

/** The brand's file with its folded corner, only its outline left: the page that isn't here. */
function MissingPage() {
  return (
    <svg aria-hidden width="60" height="68" viewBox="0 0 60 68" fill="none" className="mx-auto text-faint">
      <path
        d="M9 1.5h30L58.5 21v36a9.5 9.5 0 0 1-9.5 9.5h-40A7.5 7.5 0 0 1 1.5 59V9A7.5 7.5 0 0 1 9 1.5Z"
        className="fill-panel"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeDasharray="4.5 4.5"
        strokeLinecap="round"
      />
      <path d="M39 1.5V14a7 7 0 0 0 7 7h12.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="30" cy="41" r="7.5" fill="rgb(var(--c-accent))" />
    </svg>
  );
}

export default function NotFound() {
  return (
    <>
      <AppTheme />
      <main className="flex min-h-dvh flex-col bg-canvas px-5 pb-10 pt-6 text-ink">
        <AuthBrand />
        <div className="mx-auto my-auto w-full max-w-[460px] py-10">
          <MissingPage />
          <div className="mt-6 text-center">
            <h1 className="text-[26px] font-semibold leading-[1.25] tracking-[-0.025em]">This page isn&apos;t here</h1>
            <p className="mt-1.5 text-[15px] leading-[1.5] text-muted">
              The page moved, or the link was cut short.
              <br />
              Look for the tool you need instead.
            </p>
          </div>
          <div className="mt-7">
            <NotFoundSearch />
          </div>
          <nav aria-label="Tools" className="mt-3">
            <ul className="grid grid-cols-2 gap-2">
              {categories.map(({ slug, name }) => {
                const Icon = ICONS[slug] ?? LayoutGrid;
                return (
                  <li key={slug}>
                    <Link
                      href={`/${slug}`}
                      className="group flex h-[52px] items-center gap-3 rounded-xl border border-line bg-panel px-4 text-[14px] font-semibold transition-colors duration-150 hover:border-line-strong hover:bg-hover"
                    >
                      <Icon size={18} strokeWidth={1.9} aria-hidden className="shrink-0 text-muted" />
                      <span className="min-w-0 flex-1 truncate">{name}</span>
                      <ChevronRight
                        size={16}
                        strokeWidth={2}
                        aria-hidden
                        className="shrink-0 text-faint transition-transform duration-150 max-sm:hidden group-hover:translate-x-0.5"
                      />
                    </Link>
                  </li>
                );
              })}
            </ul>
            <Link
              href="/dashboard"
              className="mx-auto mt-3 flex h-10 w-fit items-center rounded-md px-3 text-[14px] font-medium text-muted transition-colors hover:bg-hover hover:text-ink"
            >
              All tools
            </Link>
          </nav>
        </div>
      </main>
    </>
  );
}
