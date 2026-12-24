import { creditLabel, type Tool } from "@/lib/registry/tools";

/**
 * The seam code from the landing page's blocks: coral is free, ink uses AI
 * credits, grey is a preview that does not run yet. Used wherever a tool is listed.
 */
export function seamColor(tool: Pick<Tool, "tier" | "status">): string {
  if (tool.status === "soon") return "#a5a4a2";
  return tool.tier === "free" ? "var(--fb-coral)" : "var(--fb-ink)";
}

/** "Free", "Preview", or the tool's price in a few words ("2 credits / min"), from lib/billing/prices.ts. */
export function seamLabel(tool: Pick<Tool, "tier" | "status" | "creditCost" | "creditPer">): string {
  return creditLabel(tool, true);
}

export function Seam({ tool, className = "" }: { tool: Pick<Tool, "tier" | "status">; className?: string }) {
  return (
    <span
      aria-hidden
      className={`inline-block h-[6px] w-5 shrink-0 rounded-sm ${className}`}
      style={{ background: seamColor(tool) }}
    />
  );
}

/** Seam plus its word. */
export function SeamTag({
  tool,
  className = "",
}: {
  tool: Pick<Tool, "tier" | "status" | "creditCost" | "creditPer">;
  className?: string;
}) {
  return (
    <span className={`inline-flex items-center gap-2 text-[12.5px] leading-none text-muted ${className}`}>
      <Seam tool={tool} />
      {seamLabel(tool)}
    </span>
  );
}
