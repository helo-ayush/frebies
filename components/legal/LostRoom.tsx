import type { ReactNode } from "react";
import { Clay } from "@/components/clay/Clay";

/** A page that isn't there, or that stopped: the paper plane that came down, one sentence and the ways on (`children`). */
export function LostRoom({ title, line, className = "", children }: { title: string; line: string; className?: string; children: ReactNode }) {
  return (
    <div data-room="document" data-clay-area className={`lg-lost in-room ${className}`}>
      <Clay name="lost" lively playable />
      <h1 className="app-h1">{title}</h1>
      <p>{line}</p>
      <div className="lg-ways">{children}</div>
    </div>
  );
}
