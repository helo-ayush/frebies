// Makes the PNG/ICO icons from app/icon.svg (run by hand when the logo changes):
//   app/favicon.ico (16/32/48), app/apple-icon.png (180), public/icon-192.png, public/icon-512.png,
//   public/icon-maskable-512.png. The ICO holds PNG images, which every current browser reads.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const svg = fs.readFileSync(path.join(root, "app", "icon.svg"));
const PAPER = "#e9e9e6";

/** The logo at `size`, optionally centred on a paper square with `pad` (0-0.5) of margin. */
async function logo(size, { pad = 0, bg = null } = {}) {
  const inner = Math.round(size * (1 - pad * 2));
  const mark = await sharp(svg, { density: 1200 }).resize(inner, inner).png().toBuffer();
  return sharp({ create: { width: size, height: size, channels: 4, background: bg ?? { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: mark, gravity: "centre" }])
    .png()
    .toBuffer();
}

function ico(pngs) {
  const header = Buffer.alloc(6 + 16 * pngs.length);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(pngs.length, 4);
  let offset = header.length;
  pngs.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, e); header.writeUInt8(size >= 256 ? 0 : size, e + 1);
    header.writeUInt16LE(1, e + 4); header.writeUInt16LE(32, e + 6);
    header.writeUInt32LE(data.length, e + 8); header.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...pngs.map((p) => p.data)]);
}

const out = (rel, buf) => { fs.writeFileSync(path.join(root, rel), buf); console.log(rel, buf.length, "bytes"); };
out("app/favicon.ico", ico(await Promise.all([16, 32, 48].map(async (size) => ({ size, data: await logo(size) })))));
out("app/apple-icon.png", await logo(180, { pad: 0.16, bg: PAPER }));
out("public/icon-192.png", await logo(192, { pad: 0.1, bg: PAPER }));
out("public/icon-512.png", await logo(512, { pad: 0.1, bg: PAPER }));
out("public/icon-maskable-512.png", await logo(512, { pad: 0.22, bg: PAPER }));
