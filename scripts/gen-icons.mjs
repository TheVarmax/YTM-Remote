// Generates the app icons (PNG + SVG) into web/public without any image dependencies.
// Design: dark square, accent ring, play triangle — a "remote" for music.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const OUT = path.resolve(import.meta.dirname, "../web/public");
const BG = [11, 11, 15];
const ACCENT = [255, 78, 106];
const WHITE = [255, 255, 255];

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgb) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    rgb.copy(raw, y * (size * 3 + 1) + 1, y * size * 3, (y + 1) * size * 3);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// Shape in unit coordinates (0..1). `scale` shrinks the artwork for maskable safe zone.
function colorAt(x, y, scale) {
  const cx = 0.5, cy = 0.5;
  const dx = (x - cx) / scale, dy = (y - cy) / scale;
  const r = Math.hypot(dx, dy);
  // play triangle (pointing right), centred on its centroid so it looks centred in the ring
  const tx = dx - 0.018, ty = dy;
  const inTri = tx > -0.095 && tx < 0.135 && Math.abs(ty) < (0.135 - tx) * 0.58;
  if (inTri) return WHITE;
  if (r < 0.32 && r > 0.255) return ACCENT;
  return BG;
}

function render(size, scale) {
  const SS = 4;
  const buf = Buffer.alloc(size * size * 3);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const c = colorAt((x + (sx + 0.5) / SS) / size, (y + (sy + 0.5) / SS) / size, scale);
          r += c[0]; g += c[1]; b += c[2];
        }
      }
      const i = (y * size + x) * 3;
      const n = SS * SS;
      buf[i] = Math.round(r / n); buf[i + 1] = Math.round(g / n); buf[i + 2] = Math.round(b / n);
    }
  }
  return png(size, buf);
}

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, "icon-192.png"), render(192, 1));
fs.writeFileSync(path.join(OUT, "icon-512.png"), render(512, 1));
fs.writeFileSync(path.join(OUT, "icon-maskable-512.png"), render(512, 0.8));
fs.writeFileSync(path.join(OUT, "apple-touch-icon.png"), render(180, 1));
fs.writeFileSync(
  path.join(OUT, "icon.svg"),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="22" fill="#0b0b0f"/><circle cx="50" cy="50" r="28.75" fill="none" stroke="#ff4e6a" stroke-width="6.5"/><path d="M42.3 36.7 L65.3 50 L42.3 63.3 Z" fill="#fff"/></svg>\n`,
);
// Windows shell icon: an ICO with PNG-compressed entries (supported since Windows Vista).
const icoSizes = [256, 64, 48, 32, 24, 16];
const images = icoSizes.map(size => render(size, 1));
const header = Buffer.alloc(6 + icoSizes.length * 16);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(icoSizes.length, 4);
let offset = header.length;
icoSizes.forEach((size, i) => {
  const e = 6 + i * 16;
  header[e] = size >= 256 ? 0 : size;
  header[e + 1] = size >= 256 ? 0 : size;
  header.writeUInt16LE(1, e + 4);
  header.writeUInt16LE(32, e + 6);
  header.writeUInt32LE(images[i].length, e + 8);
  header.writeUInt32LE(offset, e + 12);
  offset += images[i].length;
});
fs.writeFileSync(path.resolve(import.meta.dirname, "../desktop/YtmRemote.Shell/app.ico"), Buffer.concat([header, ...images]));
console.log("icons written to", OUT);
