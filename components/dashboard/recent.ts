import { getTool, tools, type Tool } from "@/lib/registry/tools";

const STORE = "frebies:recent";
const KEEP = 4;

function read(): string[] {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(STORE) ?? "[]");
    return Array.isArray(saved) ? saved.filter((path): path is string => typeof path === "string") : [];
  } catch {
    return [];
  }
}

/** Puts a tool page first in the list of recently opened tools. Kept in this browser only. */
export function rememberTool(pathname: string) {
  const [category, slug] = pathname.split("/").filter(Boolean);
  const tool = getTool(category ?? "", slug ?? "");
  if (!tool || tool.status === "soon") return;
  try {
    window.localStorage.setItem(STORE, JSON.stringify([tool.path, ...read().filter((path) => path !== tool.path)].slice(0, KEEP)));
  } catch {
    // Storage can be blocked; the dashboard then has no "Recent" row.
  }
}

export function recentTools(): Tool[] {
  return read()
    .map((path) => tools.find((tool) => tool.path === path))
    .filter((tool): tool is Tool => Boolean(tool));
}
