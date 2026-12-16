import sharp from "sharp";
import { readFileSync } from "node:fs";

const svg = readFileSync(new URL("../public/favicon.svg", import.meta.url));
const out = (name) => new URL(`../public/icons/${name}`, import.meta.url).pathname;

import { mkdirSync } from "node:fs";
mkdirSync(new URL("../public/icons/", import.meta.url), { recursive: true });

for (const size of [192, 512]) {
  await sharp(svg, { density: 384 }).resize(size, size).png().toFile(out(`icon-${size}.png`));
}

// Maskable icons need a full-bleed background and the glyph inside the ~80% safe zone.
const glyph = await sharp(svg, { density: 384 }).resize(360, 360).png().toBuffer();
await sharp({ create: { width: 512, height: 512, channels: 4, background: "#1a73e8" } })
  .composite([{ input: glyph, gravity: "center" }])
  .png()
  .toFile(out("maskable-512.png"));
console.log("icons written");
