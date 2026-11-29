/**
 * Zero-dependency photo quality and slot subject checks for guided phone capture.
 *
 * Decodes PNG and baseline JPEG luminance grids directly in pure TypeScript (no native
 * binaries or npm packages), measures brightness, glare and Laplacian edge sharpness on a
 * canonical resampled grid, and checks Stage 1 `perceive` observations against the target
 * checklist slot so bad or misplaced shots get an immediate plain retake reason.
 */
import { createHash } from "node:crypto";
import { deflateSync, inflateSync } from "node:zlib";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { isVisible, partLabel } from "./checklist.ts";
import type { Mapping, TemplateMap } from "./reconcile.ts";
import type { Checklist, Filled, Item, Observations, Part } from "./types.ts";

export type QualityIssue = "dark" | "blurred" | "glare" | "wrong_subject" | "unreadable_meter" | "service_unavailable";

export type PixelMetrics = {
  width: number;
  height: number;
  meanLuminance: number;
  laplacianVariance: number;
  glareRatio: number;
  centerGlareRatio: number;
  decodedOnServer: boolean;
};

export type PixelQualityVerdict = {
  passed: boolean;
  issue: "dark" | "blurred" | "glare" | null;
  reason: string;
  metrics: PixelMetrics;
};

export type CaptureSlot = {
  slotId: string;
  itemId: string;
  partId: string;
  itemTitle: string;
  partLabel: string;
  displayLabel: string;
  blockName: string;
  segmentName: string;
  required: boolean;
  expectedCategory: string | null;
  needsReadableMeter: boolean;
  guidance: string;
  capturedFiles: string[];
  status: "captured" | "skipped" | "needed";
};

export type SubjectMatchVerdict = {
  accepted: boolean;
  issue: QualityIssue | null;
  reason: string;
  detectedCategory: string;
  expectedCategory: string | null;
  suggestedSlot: { slotId: string; displayLabel: string } | null;
};

export type CaptureState = {
  slotOverrides: Record<string, string>;
  skippedSlots: string[];
};

export const QUALITY_THRESHOLDS = {
  canonicalMaxDim: 240,
  minCheckDimension: 24,
  darkMaxLuminance: 38,
  glareMaxMeanLuminance: 232,
  glareMaxOverallRatio: 0.45,
  glareMaxCenterRatio: 0.28,
  glareCenterMinMeanLuminance: 165,
  blurMinLaplacianVariance: 45,
} as const;

export const PLAIN_QUALITY_REASONS = {
  dark: "This photo is too dark to read details. Turn on the torch or cellar light and take it again.",
  blurred: "This photo looks blurred. Hold the phone steady and tap to focus so labels and fuse markings are readable.",
  glare: "Bright glare covers part of the image. Step slightly to the side and take it again.",
  unusable: "This photo is not clear enough to read details. Adjust the angle or lighting and take it again.",
  unreadableMeter: "No meter number or reading could be read from this photo. Move closer so the meter digits and serial number are clear, then take it again.",
} as const;

const CATEGORY_LABELS: Record<string, string> = {
  roof: "the roof",
  roof_tile: "a roof tile close-up",
  meter_cabinet: "the meter cabinet",
  house_connection: "the house connection box",
  heating_system: "the heating system",
  heat_pump_location: "the outdoor heat pump location",
  heat_pump_indoor: "the indoor heat pump area",
  solar_thermal: "the solar thermal system",
  existing_systems: "an existing PV or wallbox system",
  scaffolding: "the scaffolding area",
  access: "the access route or doorway",
  other: "something outside the checklist",
};

const CATEGORY_GUIDANCE: Record<string, string> = {
  roof: "Stand back so the full roof slope, ridge, eaves and any chimneys or skylights are visible.",
  roof_tile: "Frame two or three tiles close up so the tile profile and material are clear.",
  meter_cabinet: "Open the cabinet door wide so the backing board, fuse rows, meter and free space are all visible.",
  house_connection: "Show the house connection box and the main fuse rating label clearly.",
  heating_system: "Capture the boiler or heater together with a readable view of its type plate.",
  heat_pump_location: "Show the planned outdoor unit spot and the distance toward the nearest neighbour boundary.",
  heat_pump_indoor: "Show the cellar or utility room space and the wall penetration area.",
  solar_thermal: "Show the existing solar thermal collectors or hot water piping.",
  existing_systems: "Show the existing inverter, storage battery or wallbox clearly.",
  scaffolding: "Show the facade and ground space where scaffolding would stand.",
  access: "Show the narrowest doorway, stairs or passage along the carry route.",
};

const ZIGZAG = [
   0,  1,  8, 16,  9,  2,  3, 10,
  17, 24, 32, 25, 18, 11,  4,  5,
  12, 19, 26, 33, 40, 48, 41, 34,
  27, 20, 13,  6,  7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36,
  29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63,
];

const IDCT_COS = (() => {
  const table = new Float64Array(64);
  for (let u = 0; u < 8; u++) {
    const scale = u === 0 ? Math.SQRT1_2 : 1;
    for (let x = 0; x < 8; x++) {
      table[u * 8 + x] = scale * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
    }
  }
  return table;
})();

/** Checks magic bytes against file extension for JPEG, PNG, WebP and HEIC uploads. */
export function validatePhotoMagicBytes(buffer: Buffer, filename: string): boolean {
  const ext = extname(filename).toLowerCase();
  if (buffer.length < 12) return false;
  if ((ext === ".jpg" || ext === ".jpeg") && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return true;
  }
  if (
    ext === ".png" &&
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return true;
  }
  if (
    ext === ".webp" &&
    buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
    buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50
  ) {
    return true;
  }
  if (ext === ".heic") {
    const ftyp = buffer.toString("ascii", 4, 8);
    const brand = buffer.toString("ascii", 8, 12);
    if (ftyp === "ftyp" && ["heic", "heix", "mif1", "msf1"].includes(brand)) return true;
  }
  return false;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/** Decodes an 8-bit or 16-bit non-interlaced PNG into a canonical downsampled luminance grid. */
export function decodePngLuma(
  buf: Buffer,
  maxDim = QUALITY_THRESHOLDS.canonicalMaxDim,
): { origWidth: number; origHeight: number; width: number; height: number; luma: Float64Array } | null {
  try {
    if (
      buf.length < 33 ||
      buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47 ||
      buf[4] !== 0x0d || buf[5] !== 0x0a || buf[6] !== 0x1a || buf[7] !== 0x0a
    ) {
      return null;
    }
    let pos = 8;
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = 0;
    let interlace = 0;
    let palette: Buffer | null = null;
    const idatParts: Buffer[] = [];

    while (pos + 12 <= buf.length) {
      const len = buf.readUInt32BE(pos);
      const type = buf.toString("ascii", pos + 4, pos + 8);
      const dataStart = pos + 8;
      const dataEnd = dataStart + len;
      if (dataEnd + 4 > buf.length) break;
      const chunk = buf.subarray(dataStart, dataEnd);
      if (type === "IHDR" && len >= 13) {
        width = chunk.readUInt32BE(0);
        height = chunk.readUInt32BE(4);
        bitDepth = chunk[8];
        colorType = chunk[9];
        interlace = chunk[12];
      } else if (type === "PLTE") {
        palette = chunk;
      } else if (type === "IDAT") {
        idatParts.push(chunk);
      } else if (type === "IEND") {
        break;
      }
      pos = dataEnd + 4;
    }

    if (width <= 0 || height <= 0 || width > 10000 || height > 10000 || interlace !== 0 || idatParts.length === 0) {
      return null;
    }
    if (bitDepth !== 8 && bitDepth !== 16) return null;
    const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
    if (channels === 0) return null;
    if (colorType === 3 && (!palette || bitDepth !== 8)) return null;

    const bytesPerSample = bitDepth === 16 ? 2 : 1;
    const bpp = channels * bytesPerSample;
    const rowBytes = width * bpp;
    const expectedLen = height * (1 + rowBytes);
    const inflated = inflateSync(Buffer.concat(idatParts), { maxOutputLength: Math.max(expectedLen + 1024, 64 * 1024 * 1024) });
    if (inflated.length < expectedLen) return null;

    const scale = Math.min(1, maxDim / Math.max(width, height));
    const dstW = Math.max(1, Math.round(width * scale));
    const dstH = Math.max(1, Math.round(height * scale));
    const accum = new Float64Array(dstW * dstH);
    const counts = new Uint32Array(dstW * dstH);

    const prev = new Uint8Array(rowBytes);
    const curr = new Uint8Array(rowBytes);

    const xMap = new Uint16Array(width);
    for (let x = 0; x < width; x++) {
      xMap[x] = Math.min(dstW - 1, Math.floor((x * dstW) / width));
    }

    for (let y = 0; y < height; y++) {
      const rowOffset = y * (1 + rowBytes);
      const filter = inflated[rowOffset];
      const srcBase = rowOffset + 1;
      for (let i = 0; i < rowBytes; i++) {
        const raw = inflated[srcBase + i];
        const a = i >= bpp ? curr[i - bpp] : 0;
        const b = prev[i];
        const c = i >= bpp ? prev[i - bpp] : 0;
        if (filter === 0) curr[i] = raw;
        else if (filter === 1) curr[i] = (raw + a) & 0xff;
        else if (filter === 2) curr[i] = (raw + b) & 0xff;
        else if (filter === 3) curr[i] = (raw + ((a + b) >> 1)) & 0xff;
        else if (filter === 4) curr[i] = (raw + paethPredictor(a, b, c)) & 0xff;
        else return null;
      }

      const dstY = Math.min(dstH - 1, Math.floor((y * dstH) / height));
      const dstRow = dstY * dstW;
      for (let x = 0; x < width; x++) {
        const px = x * bpp;
        let lum = 0;
        if (colorType === 0 || colorType === 4) {
          lum = curr[px];
        } else if (colorType === 3 && palette) {
          const pIdx = curr[px] * 3;
          const r = palette[pIdx] ?? 0;
          const g = palette[pIdx + 1] ?? 0;
          const b = palette[pIdx + 2] ?? 0;
          lum = (77 * r + 150 * g + 29 * b) >> 8;
        } else {
          const r = curr[px];
          const g = curr[px + bytesPerSample];
          const b = curr[px + 2 * bytesPerSample];
          lum = (77 * r + 150 * g + 29 * b) >> 8;
        }
        const cell = dstRow + xMap[x];
        accum[cell] += lum;
        counts[cell] += 1;
      }
      prev.set(curr);
    }

    const luma = new Float64Array(dstW * dstH);
    for (let i = 0; i < luma.length; i++) {
      luma[i] = counts[i] > 0 ? accum[i] / counts[i] : 0;
    }
    return { origWidth: width, origHeight: height, width: dstW, height: dstH, luma };
  } catch {
    return null;
  }
}

type HuffNode = { sym?: number; left?: HuffNode; right?: HuffNode };

function buildHuffmanTree(counts: Uint8Array, symbols: Uint8Array): HuffNode {
  const root: HuffNode = {};
  let code = 0;
  let symIdx = 0;
  for (let len = 1; len <= 16; len++) {
    const count = counts[len - 1];
    for (let i = 0; i < count; i++) {
      const sym = symbols[symIdx++];
      let node = root;
      for (let bit = len - 1; bit >= 0; bit--) {
        const b = (code >> bit) & 1;
        if (b === 0) {
          if (!node.left) node.left = {};
          node = node.left;
        } else {
          if (!node.right) node.right = {};
          node = node.right;
        }
      }
      node.sym = sym;
      code += 1;
    }
    code <<= 1;
  }
  return root;
}

function idct8x8(coeff: Int32Array, out: Uint8Array): void {
  const tmp = new Float64Array(64);
  for (let y = 0; y < 8; y++) {
    const rowOff = y * 8;
    for (let x = 0; x < 8; x++) {
      let s = 0;
      for (let u = 0; u < 8; u++) {
        const c = coeff[rowOff + u];
        if (c !== 0) s += c * IDCT_COS[u * 8 + x];
      }
      tmp[rowOff + x] = 0.5 * s;
    }
  }
  for (let x = 0; x < 8; x++) {
    for (let y = 0; y < 8; y++) {
      let s = 0;
      for (let v = 0; v < 8; v++) {
        s += tmp[v * 8 + x] * IDCT_COS[v * 8 + y];
      }
      const val = Math.round(0.5 * s + 128);
      out[y * 8 + x] = val < 0 ? 0 : val > 255 ? 255 : val;
    }
  }
}

/** Decodes a baseline sequential DCT JPEG (SOF0) into a canonical downsampled luminance grid. */
export function decodeJpegLuma(
  buf: Buffer,
  maxDim = QUALITY_THRESHOLDS.canonicalMaxDim,
): { origWidth: number; origHeight: number; width: number; height: number; luma: Float64Array } | null {
  try {
    if (buf.length < 20 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
    let pos = 2;
    const qTables: (Int32Array | undefined)[] = [undefined, undefined, undefined, undefined];
    const dcTables: (HuffNode | undefined)[] = [undefined, undefined, undefined, undefined];
    const acTables: (HuffNode | undefined)[] = [undefined, undefined, undefined, undefined];

    let width = 0;
    let height = 0;
    let restartInterval = 0;
    type Comp = { id: number; h: number; v: number; qId: number; dcId: number; acId: number };
    let comps: Comp[] = [];
    let scanComps: Comp[] = [];
    let scanStart = -1;

    while (pos < buf.length) {
      if (buf[pos] !== 0xff) {
        pos += 1;
        continue;
      }
      while (pos < buf.length && buf[pos] === 0xff) pos += 1;
      if (pos >= buf.length) break;
      const marker = buf[pos++];
      if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
        if (marker === 0xd9) break;
        continue;
      }
      if (pos + 2 > buf.length) return null;
      const segLen = buf.readUInt16BE(pos);
      if (segLen < 2 || pos + segLen > buf.length) return null;
      const segStart = pos + 2;
      const segEnd = pos + segLen;

      if (marker === 0xdb) {
        let off = segStart;
        while (off < segEnd) {
          const info = buf[off++];
          const pq = info >> 4;
          const tq = info & 0x0f;
          const qt = new Int32Array(64);
          for (let i = 0; i < 64; i++) {
            if (pq === 0) {
              if (off >= segEnd) return null;
              qt[i] = buf[off++];
            } else {
              if (off + 2 > segEnd) return null;
              qt[i] = buf.readUInt16BE(off);
              off += 2;
            }
          }
          qTables[tq] = qt;
        }
      } else if (marker === 0xc0) {
        if (segEnd - segStart < 6) return null;
        const precision = buf[segStart];
        if (precision !== 8) return null;
        height = buf.readUInt16BE(segStart + 1);
        width = buf.readUInt16BE(segStart + 3);
        const nf = buf[segStart + 5];
        if (segEnd - segStart < 6 + nf * 3) return null;
        comps = [];
        for (let i = 0; i < nf; i++) {
          const base = segStart + 6 + i * 3;
          const id = buf[base];
          const hv = buf[base + 1];
          const qId = buf[base + 2];
          comps.push({ id, h: Math.max(1, hv >> 4), v: Math.max(1, hv & 0x0f), qId, dcId: 0, acId: 0 });
        }
      } else if (marker === 0xc1 || marker === 0xc2) {
        // Extended / progressive DCT not decoded here; client metrics fallback handles if present.
        return null;
      } else if (marker === 0xc4) {
        let off = segStart;
        while (off < segEnd) {
          if (off + 17 > segEnd) return null;
          const info = buf[off++];
          const tc = info >> 4;
          const th = info & 0x0f;
          const counts = buf.subarray(off, off + 16);
          off += 16;
          let totalSyms = 0;
          for (let i = 0; i < 16; i++) totalSyms += counts[i];
          if (off + totalSyms > segEnd) return null;
          const syms = buf.subarray(off, off + totalSyms);
          off += totalSyms;
          const tree = buildHuffmanTree(counts, syms);
          if (tc === 0) dcTables[th] = tree;
          else acTables[th] = tree;
        }
      } else if (marker === 0xdd) {
        if (segEnd - segStart >= 2) restartInterval = buf.readUInt16BE(segStart);
      } else if (marker === 0xda) {
        if (comps.length === 0 || segEnd - segStart < 1) return null;
        const ns = buf[segStart];
        if (segEnd - segStart < 1 + ns * 2 + 3) return null;
        scanComps = [];
        for (let i = 0; i < ns; i++) {
          const cs = buf[segStart + 1 + i * 2];
          const tdta = buf[segStart + 2 + i * 2];
          const found = comps.find((c) => c.id === cs);
          if (!found) return null;
          found.dcId = tdta >> 4;
          found.acId = tdta & 0x0f;
          scanComps.push(found);
        }
        scanStart = segEnd;
        break;
      }
      pos = segEnd;
    }

    if (width <= 0 || height <= 0 || width > 10000 || height > 10000 || scanStart < 0 || scanComps.length === 0) {
      return null;
    }

    const maxH = Math.max(...comps.map((c) => c.h));
    const maxV = Math.max(...comps.map((c) => c.v));
    const mcuW = maxH * 8;
    const mcuH = maxV * 8;
    const mcusX = Math.ceil(width / mcuW);
    const mcusY = Math.ceil(height / mcuH);

    const scale = Math.min(1, maxDim / Math.max(width, height));
    const dstW = Math.max(1, Math.round(width * scale));
    const dstH = Math.max(1, Math.round(height * scale));
    const accum = new Float64Array(dstW * dstH);
    const counts = new Uint32Array(dstW * dstH);

    const xMap = new Uint16Array(width);
    for (let x = 0; x < width; x++) xMap[x] = Math.min(dstW - 1, Math.floor((x * dstW) / width));
    const yMap = new Uint16Array(height);
    for (let y = 0; y < height; y++) yMap[y] = Math.min(dstH - 1, Math.floor((y * dstH) / height));

    let bytePos = scanStart;
    let bitBuf = 0;
    let bitCount = 0;
    let hitRestart = false;

    const nextEntropyByte = (): number => {
      if (hitRestart || bytePos >= buf.length) return -1;
      const b = buf[bytePos++];
      if (b !== 0xff) return b;
      while (bytePos < buf.length && buf[bytePos] === 0xff) bytePos += 1;
      if (bytePos >= buf.length) return -1;
      const m = buf[bytePos++];
      if (m === 0x00) return 0xff;
      if (m >= 0xd0 && m <= 0xd7) {
        hitRestart = true;
        return -1;
      }
      bytePos -= 2;
      return -1;
    };

    const readBit = (): number => {
      if (bitCount === 0) {
        const nb = nextEntropyByte();
        if (nb < 0) return -1;
        bitBuf = nb;
        bitCount = 8;
      }
      bitCount -= 1;
      return (bitBuf >> bitCount) & 1;
    };

    const readBits = (n: number): number => {
      let v = 0;
      for (let i = 0; i < n; i++) {
        const b = readBit();
        if (b < 0) return -1;
        v = (v << 1) | b;
      }
      return v;
    };

    const receiveExtend = (n: number): number => {
      if (n === 0) return 0;
      const v = readBits(n);
      if (v < 0) return 0;
      return v < (1 << (n - 1)) ? v - ((1 << n) - 1) : v;
    };

    const decodeHuff = (tree: HuffNode | undefined): number => {
      if (!tree) return -1;
      let node: HuffNode | undefined = tree;
      while (node && node.sym === undefined) {
        const b = readBit();
        if (b < 0) return -1;
        node = b === 0 ? node.left : node.right;
      }
      return node?.sym ?? -1;
    };

    const dcPred = new Int32Array(scanComps.length);
    const coeff = new Int32Array(64);
    const blockPixels = new Uint8Array(64);
    let mcuCounter = 0;

    for (let my = 0; my < mcusY; my++) {
      for (let mx = 0; mx < mcusX; mx++) {
        if (restartInterval > 0 && mcuCounter > 0 && mcuCounter % restartInterval === 0) {
          bitBuf = 0;
          bitCount = 0;
          dcPred.fill(0);
          if (!hitRestart) {
            while (bytePos + 1 < buf.length && buf[bytePos] === 0xff && buf[bytePos + 1] === 0xff) bytePos += 1;
            if (bytePos + 1 < buf.length && buf[bytePos] === 0xff && buf[bytePos + 1] >= 0xd0 && buf[bytePos + 1] <= 0xd7) {
              bytePos += 2;
            }
          }
          hitRestart = false;
        }

        for (let ci = 0; ci < scanComps.length; ci++) {
          const comp = scanComps[ci];
          const qt = qTables[comp.qId];
          const dcTree = dcTables[comp.dcId];
          const acTree = acTables[comp.acId];
          if (!qt || !dcTree || !acTree) return null;
          const isLuma = ci === 0;

          for (let bv = 0; bv < comp.v; bv++) {
            for (let bh = 0; bh < comp.h; bh++) {
              if (isLuma) coeff.fill(0);
              const dcSym = decodeHuff(dcTree);
              if (dcSym < 0) return null;
              const diff = receiveExtend(dcSym);
              dcPred[ci] += diff;
              if (isLuma) coeff[0] = dcPred[ci] * qt[0];

              let k = 1;
              while (k < 64) {
                const acSym = decodeHuff(acTree);
                if (acSym < 0) return null;
                if (acSym === 0x00) break;
                if (acSym === 0xf0) {
                  k += 16;
                  continue;
                }
                const run = acSym >> 4;
                const size = acSym & 0x0f;
                k += run;
                if (k >= 64) break;
                const acVal = receiveExtend(size);
                if (isLuma) coeff[ZIGZAG[k]] = acVal * qt[k];
                k += 1;
              }

              if (isLuma) {
                idct8x8(coeff, blockPixels);
                const scaleX = maxH / comp.h;
                const scaleY = maxV / comp.v;
                const baseX = mx * mcuW + bh * 8 * scaleX;
                const baseY = my * mcuH + bv * 8 * scaleY;
                for (let py = 0; py < 8; py++) {
                  for (let sy = 0; sy < scaleY; sy++) {
                    const imgY = baseY + py * scaleY + sy;
                    if (imgY >= height) continue;
                    const dstRow = yMap[imgY] * dstW;
                    for (let px = 0; px < 8; px++) {
                      const lum = blockPixels[py * 8 + px];
                      for (let sx = 0; sx < scaleX; sx++) {
                        const imgX = baseX + px * scaleX + sx;
                        if (imgX >= width) continue;
                        const cell = dstRow + xMap[imgX];
                        accum[cell] += lum;
                        counts[cell] += 1;
                      }
                    }
                  }
                }
              }
            }
          }
        }
        mcuCounter += 1;
      }
    }

    const luma = new Float64Array(dstW * dstH);
    for (let i = 0; i < luma.length; i++) {
      luma[i] = counts[i] > 0 ? accum[i] / counts[i] : 0;
    }
    return { origWidth: width, origHeight: height, width: dstW, height: dstH, luma };
  } catch {
    return null;
  }
}

/** Computes luminance, glare and 4-neighbor Laplacian sharpness from acanonical luminance grid. */
export function computeGridMetrics(
  origWidth: number,
  origHeight: number,
  width: number,
  height: number,
  luma: ArrayLike<number>,
  decodedOnServer = true,
): PixelMetrics {
  const total = width * height;
  if (total === 0) {
    return { width: origWidth, height: origHeight, meanLuminance: 128, laplacianVariance: 100, glareRatio: 0, centerGlareRatio: 0, decodedOnServer };
  }
  let sum = 0;
  let glareCount = 0;
  let centerCount = 0;
  let centerGlareCount = 0;

  const x0 = Math.floor(width * 0.15);
  const x1 = Math.ceil(width * 0.85);
  const y0 = Math.floor(height * 0.25);
  const y1 = Math.ceil(height * 0.88);

  for (let y = 0; y < height; y++) {
    const inY = y >= y0 && y < y1;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const v = luma[row + x];
      sum += v;
      const bright = v >= 250;
      if (bright) glareCount += 1;
      if (inY && x >= x0 && x < x1) {
        centerCount += 1;
        if (bright) centerGlareCount += 1;
      }
    }
  }

  let lapSum = 0;
  let lapSqSum = 0;
  let lapN = 0;
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      const lap = 4 * luma[idx] - luma[idx - 1] - luma[idx + 1] - luma[idx - width] - luma[idx + width];
      lapSum += lap;
      lapSqSum += lap * lap;
      lapN += 1;
    }
  }

  const lapMean = lapN > 0 ? lapSum / lapN : 0;
  const lapVar = lapN > 0 ? Math.max(0, lapSqSum / lapN - lapMean * lapMean) : 0;

  return {
    width: origWidth,
    height: origHeight,
    meanLuminance: Math.round((sum / total) * 100) / 100,
    laplacianVariance: Math.round(lapVar * 100) / 100,
    glareRatio: Math.round((glareCount / total) * 10000) / 10000,
    centerGlareRatio: centerCount > 0 ? Math.round((centerGlareCount / centerCount) * 10000) / 10000 : 0,
    decodedOnServer,
  };
}

function sanitizeClientMetrics(hint?: Partial<PixelMetrics> | null): PixelMetrics | null {
  if (!hint || typeof hint !== "object") return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const w = num(hint.width);
  const h = num(hint.height);
  const mean = num(hint.meanLuminance);
  const lap = num(hint.laplacianVariance);
  const glare = num(hint.glareRatio);
  const centerGlare = num(hint.centerGlareRatio);
  if (w === null || h === null || mean === null || lap === null || glare === null) return null;
  return {
    width: Math.max(1, Math.min(20000, Math.round(w))),
    height: Math.max(1, Math.min(20000, Math.round(h))),
    meanLuminance: Math.max(0, Math.min(255, mean)),
    laplacianVariance: Math.max(0, lap),
    glareRatio: Math.max(0, Math.min(1, glare)),
    centerGlareRatio: Math.max(0, Math.min(1, centerGlare ?? glare)),
    decodedOnServer: false,
  };
}

/** Analyzes PNG or baseline JPEG bytes on the server, falling back to validated client canvas metrics for progressive/HEIC/WebP formats. */
export function analyzePhotoPixels(buffer: Buffer, clientHint?: Partial<PixelMetrics> | null): PixelQualityVerdict {
  const decoded = decodePngLuma(buffer) ?? decodeJpegLuma(buffer);
  const metrics = decoded
    ? computeGridMetrics(decoded.origWidth, decoded.origHeight, decoded.width, decoded.height, decoded.luma, true)
    : sanitizeClientMetrics(clientHint) ?? {
        width: 0,
        height: 0,
        meanLuminance: 128,
        laplacianVariance: 100,
        glareRatio: 0,
        centerGlareRatio: 0,
        decodedOnServer: false,
      };
  return evaluatePixelQuality(metrics);
}

/** Evaluates pixel metrics in root-cause order (dark, glare, blurred) with plain retake reasons. */
export function evaluatePixelQuality(metrics: PixelMetrics): PixelQualityVerdict {
  if (metrics.width < QUALITY_THRESHOLDS.minCheckDimension || metrics.height < QUALITY_THRESHOLDS.minCheckDimension) {
    return { passed: true, issue: null, reason: "", metrics };
  }
  if (metrics.meanLuminance < QUALITY_THRESHOLDS.darkMaxLuminance) {
    return { passed: false, issue: "dark", reason: PLAIN_QUALITY_REASONS.dark, metrics };
  }
  if (
    metrics.meanLuminance > QUALITY_THRESHOLDS.glareMaxMeanLuminance ||
    metrics.glareRatio > QUALITY_THRESHOLDS.glareMaxOverallRatio ||
    (metrics.centerGlareRatio > QUALITY_THRESHOLDS.glareMaxCenterRatio &&
      metrics.meanLuminance > QUALITY_THRESHOLDS.glareCenterMinMeanLuminance)
  ) {
    return { passed: false, issue: "glare", reason: PLAIN_QUALITY_REASONS.glare, metrics };
  }
  if (metrics.laplacianVariance < QUALITY_THRESHOLDS.blurMinLaplacianVariance) {
    return { passed: false, issue: "blurred", reason: PLAIN_QUALITY_REASONS.blurred, metrics };
  }
  return { passed: true, issue: null, reason: "", metrics };
}

function slotNeedsReadableMeter(text: string): boolean {
  return /readable\b.*\b(meter|number|reading)|\bmeter\s+(?:1\.8\.0|2\.8\.0|number|reading)/i.test(text);
}

function obsHasReadableMeter(obs: Observations): boolean {
  return (obs.observations ?? []).some(
    (o) => (o.fact === "meter_number" || o.fact === "meter_reading_kwh") && String(o.value ?? "").trim() !== "",
  );
}

function titleMatchesAny(title: string, needles: string[]): boolean {
  const low = title.toLowerCase();
  return needles.some((n) => low.includes(n.toLowerCase()));
}

/** Human-readable category noun phrase for retake prompts. */
export function categoryPlainLabel(category: string | null | undefined): string {
  if (!category) return "the requested item";
  return CATEGORY_LABELS[category] ?? category.replace(/_/g, " ");
}

/** Guidance sentence shown on the guided capture card for a checklist slot. */
export function slotFieldGuidance(expectedCategory: string | null, needsReadableMeter: boolean): string {
  if (needsReadableMeter) {
    return "Move close to the meter display so the serial number and kWh digits are sharp without flash glare.";
  }
  if (expectedCategory && CATEGORY_GUIDANCE[expectedCategory]) {
    return CATEGORY_GUIDANCE[expectedCategory];
  }
  return "Frame the subject clearly in steady light so labels and details are readable.";
}

/** Reads persisted guided capture slot overrides and skipped-slot state from `<visitDir>/capture.json`. */
export function readCaptureState(visitDir: string): CaptureState {
  const file = join(visitDir, "capture.json");
  if (!existsSync(file)) return { slotOverrides: {}, skippedSlots: [] };
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<CaptureState>;
    const slotOverrides: Record<string, string> = {};
    if (raw?.slotOverrides && typeof raw.slotOverrides === "object") {
      for (const [k, v] of Object.entries(raw.slotOverrides)) {
        if (typeof v === "string" && v.trim()) slotOverrides[k] = v.trim();
      }
    }
    const skippedSlots = Array.isArray(raw?.skippedSlots)
      ? raw.skippedSlots.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
      : [];
    return { slotOverrides, skippedSlots };
  } catch {
    return { slotOverrides: {}, skippedSlots: [] };
  }
}

/** Writes guided capture slot overrides and skipped-slot state to `<visitDir>/capture.json`. */
export function writeCaptureState(visitDir: string, state: CaptureState): void {
  mkdirSync(visitDir, { recursive: true });
  writeFileSync(
    join(visitDir, "capture.json"),
    JSON.stringify({ slotOverrides: state.slotOverrides, skippedSlots: [...new Set(state.skippedSlots)] }, null, 2),
  );
}

/**
 * Lists checklist Image slots in display order for guided capture.
 * Respects `conditionalAction` whenever its controlling item has already been answered,
 * while keeping conditional photo slots visible on brand-new unfilled visits so field capture
 * can walk through all required photos before the conversation is processed.
 */
export function listCaptureSlots(
  checklist: Checklist,
  mapping: Mapping,
  template: TemplateMap | null = null,
  filled: Filled | null = null,
  extraSlotOverrides?: Record<string, string>,
  skippedSlots: string[] = [],
  existingPhotoFiles: string[] = [],
): CaptureSlot[] {
  const mergedOverrides: Record<string, string> = {
    ...(filled?.slotOverrides ?? {}),
    ...(extraSlotOverrides ?? {}),
  };
  const skippedSet = new Set(skippedSlots);
  const existingSet = new Set(existingPhotoFiles);

  const partFilled = (itemId: string, partId: string): boolean => {
    const fi = filled?.items?.[itemId];
    if (!fi) return false;
    if (fi.type === "Image") return Boolean(fi.slots?.[partId]?.length);
    return Boolean(fi.partIds?.includes(partId));
  };

  const canEvaluateCondition = (itemId: string): boolean => {
    if (!filled) return false;
    if (filled.overrides && itemId in filled.overrides) return true;
    const fi = filled.items?.[itemId];
    return Boolean(fi && fi.status !== "missing");
  };

  const visibleOrUnanswered = (action: Item["conditionalAction"]): boolean => {
    if (!action) return true;
    if (!canEvaluateCondition(action.condition.itemId)) return true;
    return isVisible(action, partFilled);
  };

  const out: CaptureSlot[] = [];
  for (const block of checklist.blocks ?? []) {
    if (!visibleOrUnanswered(block.conditionalAction)) continue;
    for (const segment of block.segments ?? []) {
      if (!visibleOrUnanswered(segment.conditionalAction)) continue;
      for (const item of segment.items ?? []) {
        if (item.type !== "Image") continue;
        if (!visibleOrUnanswered(item.conditionalAction)) continue;
        for (const part of (item.parts ?? []) as (Part & { required?: boolean })[]) {
          const required = part.required !== false;
          const slotId = `${item.id}:${part.id}`;
          const pLabel = partLabel(part) || item.title || part.id;
          const iTitle = item.title ?? item.id;
          const displayLabel = pLabel && pLabel.toLowerCase() !== iTitle.toLowerCase()
            ? `${iTitle}: ${pLabel}`
            : iTitle;
          const combinedText = `${iTitle} ${pLabel}`;
          const own = template?.slots.find((s) => s.item === item.id && s.part === part.id && s.category);
          const rule = own ? { category: own.category as string } : mapping.slots.find((s) => titleMatchesAny(combinedText, s.titles));
          const expectedCategory = rule?.category ?? null;
          const readableMeter = slotNeedsReadableMeter(combinedText);

          const fromFilled = filled?.items?.[item.id]?.slots?.[part.id] ?? [];
          const fromOverrides = Object.entries(mergedOverrides)
            .filter(([file, target]) => (target === slotId || target === part.id) && (existingSet.size === 0 || existingSet.has(file)))
            .map(([file]) => file);
          const capturedFiles = [...new Set([...fromFilled, ...fromOverrides])].filter(
            (f) => existingSet.size === 0 || existingSet.has(f),
          );

          const status: CaptureSlot["status"] = capturedFiles.length > 0
            ? "captured"
            : skippedSet.has(slotId)
              ? "skipped"
              : "needed";

          out.push({
            slotId,
            itemId: item.id,
            partId: part.id,
            itemTitle: iTitle,
            partLabel: pLabel,
            displayLabel,
            blockName: block.name,
            segmentName: segment.name,
            required,
            expectedCategory,
            needsReadableMeter: readableMeter,
            guidance: slotFieldGuidance(expectedCategory, readableMeter),
            capturedFiles,
            status,
          });
        }
      }
    }
  }
  return out;
}

/** Checks Stage 1 `perceive` observations against the target slot's quality and subject requirements. */
export function evaluateSubjectMatch(
  obs: Observations,
  targetSlot: CaptureSlot,
  allSlots: CaptureSlot[],
): SubjectMatchVerdict {
  const detected = obs.category || "other";
  if (obs.quality?.blur) {
    return {
      accepted: false,
      issue: "blurred",
      reason: PLAIN_QUALITY_REASONS.blurred,
      detectedCategory: detected,
      expectedCategory: targetSlot.expectedCategory,
      suggestedSlot: null,
    };
  }
  if (obs.quality?.usable === false) {
    return {
      accepted: false,
      issue: "glare",
      reason: PLAIN_QUALITY_REASONS.unusable,
      detectedCategory: detected,
      expectedCategory: targetSlot.expectedCategory,
      suggestedSlot: null,
    };
  }

  const expected = targetSlot.expectedCategory;
  if (expected && detected !== expected) {
    const candidate =
      allSlots.find((s) => s.slotId !== targetSlot.slotId && s.expectedCategory === detected && s.status !== "captured") ??
      allSlots.find((s) => s.slotId !== targetSlot.slotId && s.expectedCategory === detected) ??
      null;
    const suggestedSlot = candidate ? { slotId: candidate.slotId, displayLabel: candidate.displayLabel } : null;
    const expectedText = categoryPlainLabel(expected);
    const detectedText = categoryPlainLabel(detected);
    const targetName = targetSlot.partLabel || targetSlot.itemTitle;
    const reason =
      detected === "other"
        ? `This photo does not show ${expectedText}. Retake a clear photo of ${targetName}.`
        : suggestedSlot
          ? `This looks like ${detectedText}, not ${expectedText}. Retake a photo of ${targetName}, or file this photo under ${suggestedSlot.displayLabel}.`
          : `This looks like ${detectedText}, not ${expectedText}. Retake a photo of ${targetName}.`;
    return {
      accepted: false,
      issue: "wrong_subject",
      reason,
      detectedCategory: detected,
      expectedCategory: expected,
      suggestedSlot,
    };
  }

  if (targetSlot.needsReadableMeter && !obsHasReadableMeter(obs)) {
    return {
      accepted: false,
      issue: "unreadable_meter",
      reason: PLAIN_QUALITY_REASONS.unreadableMeter,
      detectedCategory: detected,
      expectedCategory: expected,
      suggestedSlot: null,
    };
  }

  return {
    accepted: true,
    issue: null,
    reason: "",
    detectedCategory: detected,
    expectedCategory: expected,
    suggestedSlot: null,
  };
}

/** Look up any already-cached Perceive observations on disk by content SHA-256 or stem, making zero model calls. */
export function findCachedPhotoObservations(visitDir: string, fileStem: string, photoBytes: Buffer): Observations | null {
  const obsPath = join(visitDir, "photos", `${fileStem}.observations.json`);
  if (existsSync(obsPath)) {
    try {
      return JSON.parse(readFileSync(obsPath, "utf8")) as Observations;
    } catch {}
  }
  const cacheDir = join(visitDir, ".cache");
  if (!existsSync(cacheDir)) return null;
  const contentSha = createHash("sha256").update(photoBytes).digest("hex");
  try {
    for (const entry of readdirSync(cacheDir)) {
      if (!entry.startsWith("perceive-") || !entry.endsWith(".json")) continue;
      // Match exact provider cache key hash for any configured model, or empty offline model.
      const parsed = JSON.parse(readFileSync(join(cacheDir, entry), "utf8")) as Partial<Observations>;
      if (!parsed || typeof parsed.category !== "string") continue;
      const emptyModelHash = createHash("sha256")
        .update("perceive")
        .update(JSON.stringify(contentSha))
        .update("")
        .digest("hex")
        .slice(0, 32);
      if (entry === `perceive-${emptyModelHash}.json`) {
        return {
          category: parsed.category,
          observations: Array.isArray(parsed.observations) ? parsed.observations : [],
          quality: { blur: Boolean(parsed.quality?.blur), usable: parsed.quality?.usable !== false },
        };
      }
      // Also check common model names from calls.jsonl if present so offline mode reuses cloud/local cache hits.
      const callsPath = join(cacheDir, "calls.jsonl");
      if (existsSync(callsPath)) {
        const lines = readFileSync(callsPath, "utf8").split("\n").filter(Boolean);
        for (const line of lines) {
          try {
            const c = JSON.parse(line) as { stage?: string; model?: string };
            if (c.stage === "perceive" && typeof c.model === "string") {
              const h = createHash("sha256").update("perceive").update(JSON.stringify(contentSha)).update(c.model).digest("hex").slice(0, 32);
              if (entry === `perceive-${h}.json`) {
                return {
                  category: parsed.category,
                  observations: Array.isArray(parsed.observations) ? parsed.observations : [],
                  quality: { blur: Boolean(parsed.quality?.blur), usable: parsed.quality?.usable !== false },
                };
              }
            }
          } catch {}
        }
      }
    }
  } catch {}
  return null;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/** Encodes a valid 8-bit RGB PNG buffer from a pixel callback (used in deterministic tests). */
export function encodeRgbPng(
  width: number,
  height: number,
  pixelAt: (x: number, y: number) => [number, number, number],
): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 3);
    raw[rowStart] = 0; // filter: None
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixelAt(x, y);
      const off = rowStart + 1 + x * 3;
      raw[off] = r & 0xff;
      raw[off + 1] = g & 0xff;
      raw[off + 2] = b & 0xff;
    }
  }

  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}
