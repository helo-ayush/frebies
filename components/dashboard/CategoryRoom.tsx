import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Clay } from "@/components/clay/Clay";
import { seamLabel } from "@/components/ui/Seam";
import type { Category, Tool } from "@/lib/registry/tools";
import { LEAD_LINE, lineOf } from "./ToolCards";
import "./category.css";

const priceOf = (tool: Tool) => (tool.status === "soon" ? "Soon" : seamLabel(tool));

/**
 * One kind of tool as one room: the room has the colour of the kind, and its tools stand in it side by side with no
 * boxes around them. The floor under a tool lights up from where the cursor came in. A kind with a single tool gives it the whole room.
 */
export function CategoryRoom({ category, tools }: { category: Category; tools: Tool[] }) {
  const [only] = tools;
  if (tools.length === 1) {
    return (
      <section data-room={category.slug} data-clay-area data-light className="cat-room is-solo in-room">
        <Clay name={only.path} eager lively playable fit={{ grow: 1.12 }} className="cat-solo" />
        <header>
          <h1 className="app-h1">{category.title}</h1>
          <p className="cat-says">{category.description}</p>
        </header>
        <div className="cat-lone">
          <p className="cat-top">
            <span className="cat-name">{only.name}</span>
            <span className="cat-price">{priceOf(only)}</span>
          </p>
          <p className="cat-line">{LEAD_LINE[only.path] ?? lineOf(only)}</p>
          <Link href={only.path} className="fb-run !w-max">
            <span className="fb-run-label">Open {only.name}</span>
            <span className="fb-run-icon">
              <ArrowRight aria-hidden />
            </span>
          </Link>
        </div>
      </section>
    );
  }
  return (
    <section data-room={category.slug} className="cat-room">
      <header>
        <h1 className="app-h1">{category.title}</h1>
        <p className="cat-says">{category.description}</p>
      </header>
      <ul data-count={tools.length}>
        {tools.map((tool) => (
          <li key={tool.path}>
            <Link href={tool.path} data-light data-clay-area className="cat-tool">
              <span className="cat-stage">
                <Clay name={tool.path} eager fit={{ grow: 1.12 }} />
              </span>
              <span className="cat-top">
                <span className="cat-name">{tool.name}</span>
                <span className="cat-price">{priceOf(tool)}</span>
              </span>
              <span className="cat-line">{lineOf(tool)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
