"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { canHoldFile, holdFile } from "@/lib/held-file";
import type { Tool } from "@/lib/registry/tools";

/** Takes dropped files along to a tool's own page. When that does not work out, `stuck` says why, and nothing is lost without a word. */
export function useCarry(files: File[]) {
  const router = useRouter();
  /** The page being opened. */
  const [going, setGoing] = useState<string | null>(null);
  const [stuck, setStuck] = useState<{ tool: Tool; why: string } | null>(null);

  useEffect(() => setStuck(null), [files]);
  // Back to this page as it was left, with a file still on its way.
  useEffect(() => {
    const back = (event: PageTransitionEvent) => { if (event.persisted) setGoing(null); };
    window.addEventListener("pageshow", back);
    return () => window.removeEventListener("pageshow", back);
  }, []);

  async function go(tool: Tool) {
    const [file, ...more] = files;
    if (!file || going) return;
    setStuck(null);
    setGoing(tool.path);
    if (await holdFile(tool.path, file, undefined, more)) {
      router.push(tool.path);
      return;
    }
    setGoing(null);
    const large = files.some((one) => !canHoldFile(one));
    setStuck({
      tool,
      why: large ? (more.length ? "One of these files is too large to take along." : "This file is too large to take along.") : "Your browser would not take the file along.",
    });
  }

  return { going, stuck, go };
}
