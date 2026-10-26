// 生成 PWA 图标：public/icon.svg、icon-192.png、icon-512.png。
// 图案是四象限：靛蓝底色上 2x2 圆角方块，左上（重要且紧急）最亮。
// 不依赖图片库，手写最小 PNG 编码器。用法：bun apps/web/scripts/gen-icons.ts
import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const PUBLIC_DIR = join(import.meta.dir, "..", "public");
const BG = [0x4f, 0x46, 0xe5] as const;
// 每个方块的白色不透明度：Q1 Q2 / Q3 Q4
const ALPHAS = [1, 0.7, 0.7, 0.4];

// 以 0-1 归一化坐标描述方块（落在 maskable 安全区内）
const CELL = 0.27;
const GAP = 0.06;
const ORIGIN = (1 - (CELL * 2 + GAP)) / 2;
const RADIUS = 0.05;
const cells = [0, 1, 2, 3].map((i) => ({
  x: ORIGIN + (i % 2) * (CELL + GAP),
  y: ORIGIN + Math.floor(i / 2) * (CELL + GAP),
  alpha: ALPHAS[i]!,
}));

function insideRoundRect(px: number, py: number, x: number, y: number, s: number, r: number): boolean {
  if (px < x || py < y || px > x + s || py > y + s) return false;
  const cx = Math.min(Math.max(px, x + r), x + s - r);
  const cy = Math.min(Math.max(py, y + r), y + s - r);
  return (px - cx) ** 2 + (py - cy) ** 2 <= r * r;
}

function render(size: number): Buffer {
  const SS = 4; // 每像素 4x4 超采样抗锯齿
  const rowLen = size * 3 + 1;
  const raw = Buffer.alloc(rowLen * size);
  for (let y = 0; y < size; y++) {
    raw[y * rowLen] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      let white = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = (x + (sx + 0.5) / SS) / size;
          const py = (y + (sy + 0.5) / SS) / size;
          for (const c of cells) {
            if (insideRoundRect(px, py, c.x, c.y, CELL, RADIUS)) {
              white += c.alpha;
              break;
            }
          }
        }
      }
      const a = white / (SS * SS);
      const o = y * rowLen + 1 + x * 3;
      for (let ch = 0; ch < 3; ch++) raw[o + ch] = Math.round(255 * a + BG[ch]! * (1 - a));
    }
  }
  return encodePng(size, size, raw);
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(w: number, h: number, raw: Buffer): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function svg(): string {
  const n = (v: number) => +(v * 512).toFixed(2);
  const rects = cells
    .map(
      (c) =>
        `<rect x="${n(c.x)}" y="${n(c.y)}" width="${n(CELL)}" height="${n(CELL)}" rx="${n(RADIUS)}" fill="#fff" fill-opacity="${c.alpha}"/>`,
    )
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="96" fill="#4f46e5"/>${rects}</svg>\n`;
}

writeFileSync(join(PUBLIC_DIR, "icon.svg"), svg());
for (const size of [192, 512]) writeFileSync(join(PUBLIC_DIR, `icon-${size}.png`), render(size));
console.log(`图标已写入 ${PUBLIC_DIR}`);
