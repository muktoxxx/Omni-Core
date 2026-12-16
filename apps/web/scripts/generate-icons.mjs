// Generates PNG icons (O4 Check O) into ../public at build time.
// Why: Edge/Windows notification toasts reject SVG icons and fall back to a
// cached site favicon (the old purple O). PNGs are generated, not committed,
// so snapshot pushes stay text-only and CI/Docker builds produce them.
// Pure Node (zlib only), supersampled rasterisation of the same geometry
// as public/icon.svg: navy tile, ivory ring, brass tick.
import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const NAVY = [0x16, 0x23, 0x3f];
const IVORY = [0xf2, 0xea, 0xd8];
const BRASS = [0xc6, 0xa1, 0x5b];

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0)),
  ]);
}

// Geometry in 512-space, mirroring icon.svg. maskable = full-bleed tile,
// mark shrunk into the safe zone.
function sample(x, y, maskable) {
  const s = maskable ? 0.78 : 1;
  const px = (x - 256) / s + 256, py = (y - 256) / s + 256;
  if (!maskable) {
    const r = 112, dx = Math.max(r - x, x - (512 - r), 0), dy = Math.max(r - y, y - (512 - r), 0);
    if (dx * dx + dy * dy > r * r) return null; // transparent corner
  }
  // Tick: distance to the two segments, stroke 49.2 round caps/joins.
  const seg = (ax, ay, bx, by) => {
    const vx = bx - ax, vy = by - ay;
    const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy)));
    return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
  };
  if (Math.min(seg(197.1, 266.2, 243.2, 314.9), seg(243.2, 314.9, 337.9, 202.2)) <= 24.6) return BRASS;
  if (Math.abs(Math.hypot(px - 256, py - 256) - 143.4) <= 25.6) return IVORY;
  return NAVY;
}

function render(size, maskable) {
  const SS = 4, rgba = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let j = 0; j < SS; j++) for (let i = 0; i < SS; i++) {
      const c = sample(((x + (i + 0.5) / SS) / size) * 512, ((y + (j + 0.5) / SS) / size) * 512, maskable);
      if (c) { r += c[0]; g += c[1]; b += c[2]; a++; }
    }
    const o = (y * size + x) * 4, n = SS * SS;
    if (a) { rgba[o] = r / a; rgba[o + 1] = g / a; rgba[o + 2] = b / a; rgba[o + 3] = (a / n) * 255; }
  }
  return encodePng(size, rgba);
}

const out = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
mkdirSync(out, { recursive: true });
for (const [name, size, maskable] of [
  ["icon-192.png", 192, false], ["icon-512.png", 512, false],
  ["icon-maskable-512.png", 512, true], ["favicon-32.png", 32, false],
  ["favicon-16.png", 16, false], ["favicon-48.png", 48, false],
  ["icon-180.png", 180, false],
]) {
  writeFileSync(join(out, name), render(size, maskable));
  console.log("generated", name);
}
// Notification badge: monochrome white mark on transparent (Android/Windows
// tint it themselves; a full-colour tile renders as a blob at badge size).
function renderBadge(size) {
  const SS = 4, rgba = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let a = 0;
    for (let j = 0; j < SS; j++) for (let i = 0; i < SS; i++) {
      const px = ((x + (i + 0.5) / SS) / size) * 512, py = ((y + (j + 0.5) / SS) / size) * 512;
      const seg = (ax, ay, bx, by) => {
        const vx = bx - ax, vy = by - ay;
        const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy)));
        return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
      };
      if (Math.min(seg(197.1, 266.2, 243.2, 314.9), seg(243.2, 314.9, 337.9, 202.2)) <= 24.6 ||
          Math.abs(Math.hypot(px - 256, py - 256) - 143.4) <= 25.6) a++;
    }
    const o = (y * size + x) * 4;
    rgba[o] = rgba[o + 1] = rgba[o + 2] = 255;
    rgba[o + 3] = (a / (SS * SS)) * 255;
  }
  return encodePng(size, rgba);
}
writeFileSync(join(out, "badge-96.png"), renderBadge(96));
console.log("generated", "badge-96.png");
