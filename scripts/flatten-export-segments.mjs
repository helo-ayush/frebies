// Next 16's static export writes route-segment prefetch data as nested folders
// (image/compress/__next.(group)/$d$category/$d$tool/__PAGE__.txt), but the browser asks for one
// dotted file name (image/compress/__next.(group).$d$category.$d$tool.__PAGE__.txt). A plain file
// host has no rewrite for that, so each nested file is also written under the dotted name.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const out = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "out");
let written = 0;

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith("__next.")) flatten(dir, full);
    else if (entry.name !== "_next") walk(full);
  }
}

function flatten(parent, segmentDir) {
  const stack = [segmentDir];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      const dotted = path.relative(parent, full).split(path.sep).join(".");
      const target = path.join(parent, dotted);
      if (!fs.existsSync(target)) {
        fs.copyFileSync(full, target);
        written += 1;
      }
    }
  }
}

walk(out);
console.log(`wrote ${written} prefetch file(s) under their dotted names`);
