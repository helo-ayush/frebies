import type { Tool } from "@/lib/registry/tools";
import { ToolGlyph } from "@/components/icons/NavGlyph";
import { seamLabel } from "@/components/ui/Seam";

/**
 * The tool's name, in the top bar. It is part of the page (so it is in the HTML and is the page's H1) and
 * sits over the bar, which leaves that space free on tool pages (components/shell/Topbar.tsx).
 */
export function ToolHeader({ tool }: { tool: Tool }) {
  const soon = tool.status === "soon";
  return (
    <header
      data-slot="tool-header"
      className="pointer-events-none fixed left-[52px] right-[148px] top-0 z-[45] flex h-[var(--fb-bar)] items-center gap-2.5 sm:right-[290px] lg:left-[calc(var(--fb-side)+24px)]"
    >
      <ToolGlyph path={tool.path} size={19} className="shrink-0 text-muted max-lg:hidden" />
      <h1 className="min-w-0 truncate text-[15px] font-semibold">{tool.h1}</h1>
      <span
        title={soon ? "This tool is a preview. It is not connected yet." : undefined}
        className={`pointer-events-auto shrink-0 whitespace-nowrap rounded-md px-2 py-0.5 text-[12.5px] font-medium max-sm:hidden ${
          soon ? "bg-active text-muted" : tool.tier === "free" ? "bg-success-soft text-success" : "bg-active text-muted"
        }`}
      >
        {soon ? "Coming soon" : seamLabel(tool)}
      </span>
      <p className="min-w-0 truncate text-[13.5px] text-faint max-xl:hidden">{tool.tagline}</p>
    </header>
  );
}
