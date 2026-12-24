import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { getCategory, type Tool } from "@/lib/registry/tools";
import { seamLabel } from "@/components/ui/Seam";

/**
 * The tool's place and name, in the top bar. It is part of the page (so it is in the HTML and is the page's
 * H1) and sits over the bar, which leaves that space free on tool pages (components/shell/Topbar.tsx).
 */
export function ToolHeader({ tool }: { tool: Tool }) {
  const category = getCategory(tool.category);
  return (
    <header
      data-slot="tool-header"
      className="pointer-events-none fixed left-[56px] right-[190px] top-0 z-[45] flex h-[var(--fb-bar)] items-center gap-1.5 sm:right-[250px] lg:left-[calc(var(--fb-side)+56px)] lg:right-[calc((100vw-var(--fb-side))/2+max(110px,min(11vw,170px))+16px)]"
    >
      {category ? (
        <nav aria-label="Breadcrumb" className="pointer-events-auto flex shrink-0 items-center gap-1.5 max-xl:hidden">
          <Link href={`/${category.slug}`} className="text-[14px] font-medium text-muted transition-colors hover:text-ink">
            {category.name}
          </Link>
          <ChevronRight size={15} strokeWidth={2} className="text-faint" aria-hidden />
        </nav>
      ) : null}
      <h1 className="min-w-0 truncate text-[14.5px] font-semibold">{tool.h1}</h1>
      <span className="ml-1 shrink-0 whitespace-nowrap rounded-full border border-line px-2 py-0.5 text-[12px] font-medium text-muted max-xl:hidden">
        {tool.status === "soon" ? "Coming soon" : seamLabel(tool)}
      </span>
    </header>
  );
}
