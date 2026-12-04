#!/usr/bin/env node
/**
 * Generates the FloatTube app icons with zero dependencies:
 *   assets/icon.ico  — multi-size Windows icon (16 → 256 px, PNG-compressed entries)
 *   assets/icon.png  — 512 px PNG (README, Linux, store listings)
 *
 * Usage: npm run icons
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT_DIR = path.join(__dirname, '..', 'assets');
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const SUPERSAMPLE = 4; // 4x4 samples per pixel for smooth anti-aliased edges

// ---------------------------------------------------------------------------
// Shape rendering
// ---------------------------------------------------------------------------

/** Signed distance to a rounded box centred at (0,0) with half-size b and radius r. */
function sdRoundBox(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

/** Point-in-triangle test (barycentric sign method). */
function inTriangle(px, py, a, b, c) {
  const d1 = (px - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (py - b[1]);
  const d2 = (px - c[0]) * (b[1] - c[1]) - (b[0] - c[0]) * (py - c[1]);
  const d3 = (px - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (py - a[1]);
  const neg = d1 < 0 || d2 < 0 || d3 < 0;
  const pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
}

/**
 * Sample the icon at normalised coordinates u,v ∈ [0,1].
 * Returns premultiplied-free RGBA in 0..1.
 */
function sample(u, v) {
  // Coordinates centred at 0, range [-1, 1]
  const x = u * 2 - 1;
  const y = v * 2 - 1;

  // Dark rounded app tile
  const tile = sdRoundBox(x, y, 0.92, 0.92, 0.36);
  if (tile > 0) return [0, 0, 0, 0];

  const t = (y + 1) / 2;
  let r = lerp(0.16, 0.07, t);
  let g = lerp(0.16, 0.07, t);
  let b = lerp(0.19, 0.08, t);

  // Background "desktop screen": a light outlined rounded rectangle
  const screen = sdRoundBox(x, y + 0.02, 0.66, 0.5, 0.12);
  const stroke = Math.abs(screen) - 0.045;
  if (stroke < 0) {
    r = g = b = 0.78;
  }

  // The floating mini-player card, docked bottom-right (picture-in-picture)
  const cx = x - 0.3;
  const cy = y - 0.3;
  const card = sdRoundBox(cx, cy, 0.5, 0.36, 0.12);

  // Gap ring + soft shadow so the card visibly "floats" above the screen
  if (card > 0 && card < 0.09) {
    const s = 1 - smoothstep(0.0, 0.09, card);
    r = lerp(r, 0.08, s);
    g = lerp(g, 0.08, s);
    b = lerp(b, 0.09, s);
  }

  if (card <= 0) {
    // Coral → pink diagonal gradient
    const d = Math.min(Math.max((cx + cy + 0.86) / 1.72, 0), 1);
    r = lerp(1.0, 0.98, d);
    g = lerp(0.55, 0.25, d);
    b = lerp(0.3, 0.5, d);

    // White play triangle
    const A = [-0.13, -0.2];
    const B = [-0.13, 0.2];
    const C = [0.21, 0.0];
    if (inTriangle(cx, cy, A, B, C)) return [1, 1, 1, 1];
  }

  return [r, g, b, 1];
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}
function smoothstep(e0, e1, x) {
  const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1);
  return t * t * (3 - 2 * t);
}

/** Render an RGBA buffer of size×size with supersampling. */
function render(size) {
  const buf = Buffer.alloc(size * size * 4);
  const n = SUPERSAMPLE;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let ar = 0, ag = 0, ab = 0, aa = 0;
      for (let sy = 0; sy < n; sy++) {
        for (let sx = 0; sx < n; sx++) {
          const [r, g, b, a] = sample((px + (sx + 0.5) / n) / size, (py + (sy + 0.5) / n) / size);
          ar += r * a;
          ag += g * a;
          ab += b * a;
          aa += a;
        }
      }
      const i = (py * size + px) * 4;
      const count = n * n;
      if (aa > 0) {
        buf[i] = Math.round((ar / aa) * 255);
        buf[i + 1] = Math.round((ag / aa) * 255);
        buf[i + 2] = Math.round((ab / aa) * 255);
      }
      buf[i + 3] = Math.round((aa / count) * 255);
    }
  }
  return buf;
}

// ---------------------------------------------------------------------------
// PNG encoding
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData));
  return Buffer.concat([len, typeAndData, crc]);
}

function encodePng(rgba, size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------
// ICO encoding (PNG-compressed entries, supported since Windows Vista)
// ---------------------------------------------------------------------------

function encodeIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4);

  const entries = [];
  let offset = 6 + images.length * 16;
  for (const { size, png } of images) {
    const e = Buffer.alloc(16);
    e[0] = size >= 256 ? 0 : size; // 0 means 256
    e[1] = size >= 256 ? 0 : size;
    e[2] = 0; // palette
    e[3] = 0; // reserved
    e.writeUInt16LE(1, 4); // colour planes
    e.writeUInt16LE(32, 6); // bits per pixel
    e.writeUInt32LE(png.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += png.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)]);
}

// ---------------------------------------------------------------------------

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const images = ICO_SIZES.map((size) => ({ size, png: encodePng(render(size), size) }));
  fs.writeFileSync(path.join(OUT_DIR, 'icon.ico'), encodeIco(images));
  fs.writeFileSync(path.join(OUT_DIR, 'icon.png'), encodePng(render(512), 512));

  console.log(`Icons written to ${path.relative(process.cwd(), OUT_DIR) || OUT_DIR}`);
}

main();
