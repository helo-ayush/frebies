// Copies the preset voice samples into the exported site (out/voices/<id>.wav), so the voice
// previews are plain files served by Cloudflare instead of a server route.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const src = path.join(root, "lib", "audio", "voices");
const out = path.join(root, "out", "voices");
const manifest = JSON.parse(fs.readFileSync(path.join(src, "manifest.json"), "utf8"));
fs.mkdirSync(out, { recursive: true });
let n = 0;
for (const [id, entry] of Object.entries(manifest)) {
  fs.copyFileSync(path.join(src, entry.file), path.join(out, `${id}.wav`));
  n += 1;
}
console.log(`copied ${n} voice samples to out/voices`);
