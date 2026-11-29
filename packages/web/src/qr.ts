/**
 * Dependency-free ISO/IEC 18004 QR Code SVG generator (Byte mode, ECC Level L, versions 1 to 12).
 * Renders an inline SVG using CSS custom properties so it passes CSP and design token checks.
 */

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

const gfMul = (a: number, b: number) => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]);

function rsGeneratorPoly(degree: number): number[] {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: number[], eccCount: number): number[] {
  const gen = rsGeneratorPoly(eccCount);
  const res = new Array(data.length + eccCount).fill(0);
  for (let i = 0; i < data.length; i++) res[i] = data[i];
  for (let i = 0; i < data.length; i++) {
    const coeff = res[i];
    if (coeff !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coeff);
      }
    }
  }
  return res.slice(data.length);
}

// Versions 1..12 ECC Level L: [totalDataCodewords, eccPerBlock, g1Blocks, g1Data, g2Blocks, g2Data]
const SPEC_L: Record<number, [number, number, number, number, number, number]> = {
  1: [19, 7, 1, 19, 0, 0],
  2: [34, 10, 1, 34, 0, 0],
  3: [55, 15, 1, 55, 0, 0],
  4: [80, 20, 1, 80, 0, 0],
  5: [108, 26, 1, 108, 0, 0],
  6: [136, 18, 2, 68, 0, 0],
  7: [156, 20, 2, 78, 0, 0],
  8: [194, 24, 2, 97, 0, 0],
  9: [232, 30, 2, 116, 0, 0],
  10: [274, 18, 2, 68, 2, 69],
  11: [324, 20, 4, 81, 0, 0],
  12: [370, 24, 2, 92, 2, 93],
};

const ALIGN_POS: Record<number, number[]> = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
  11: [6, 30, 54],
  12: [6, 32, 58],
};

function encodeCodewords(bytes: Uint8Array): { version: number; codewords: number[] } {
  let version = 0;
  for (let v = 1; v <= 12; v++) {
    const capBytes = SPEC_L[v][0] - (v < 10 ? 2 : 3);
    if (bytes.length <= capBytes) {
      version = v;
      break;
    }
  }
  if (!version) throw new Error(`Payload too long for QR versions 1-12 (${bytes.length} bytes).`);

  const [totalData, eccPerBlock, g1Blocks, g1Data, g2Blocks, g2Data] = SPEC_L[version];
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = totalData * 8;
  const terminator = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < terminator; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataWords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let w = 0;
    for (let b = 0; b < 8; b++) w = (w << 1) | bits[i + b];
    dataWords.push(w);
  }
  const pads = [0xec, 0x11];
  let padIdx = 0;
  while (dataWords.length < totalData) {
    dataWords.push(pads[padIdx % 2]);
    padIdx++;
  }

  const dataBlocks: number[][] = [];
  const eccBlocks: number[][] = [];
  let offset = 0;
  for (let i = 0; i < g1Blocks; i++) {
    const blk = dataWords.slice(offset, offset + g1Data);
    offset += g1Data;
    dataBlocks.push(blk);
    eccBlocks.push(rsRemainder(blk, eccPerBlock));
  }
  for (let i = 0; i < g2Blocks; i++) {
    const blk = dataWords.slice(offset, offset + g2Data);
    offset += g2Data;
    dataBlocks.push(blk);
    eccBlocks.push(rsRemainder(blk, eccPerBlock));
  }

  const out: number[] = [];
  const maxDataLen = Math.max(g1Data, g2Data);
  for (let col = 0; col < maxDataLen; col++) {
    for (const blk of dataBlocks) if (col < blk.length) out.push(blk[col]);
  }
  for (let col = 0; col < eccPerBlock; col++) {
    for (const blk of eccBlocks) out.push(blk[col]);
  }
  return { version, codewords: out };
}

function buildMatrix(version: number, codewords: number[]): boolean[][] {
  const size = version * 4 + 17;
  const grid: (boolean | null)[][] = Array.from({ length: size }, () => Array(size).fill(null));
  const reserved: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));

  const setFixed = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    grid[r][c] = dark;
    reserved[r][c] = true;
  };

  const drawFinder = (r0: number, c0: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r < 0 || c < 0 || r >= size || c >= size) continue;
        const inPattern = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark = inPattern && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFixed(r, c, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  const centers = ALIGN_POS[version];
  for (const r0 of centers) {
    for (const c0 of centers) {
      if ((r0 <= 8 && c0 <= 8) || (r0 <= 8 && c0 >= size - 8) || (r0 >= size - 8 && c0 <= 8)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFixed(r0 + dr, c0 + dc, dark);
        }
      }
    }
  }

  for (let i = 8; i < size - 8; i++) {
    setFixed(6, i, i % 2 === 0);
    setFixed(i, 6, i % 2 === 0);
  }
  setFixed(size - 8, 8, true);

  // Reserve format info cells
  for (let i = 0; i <= 8; i++) {
    if (!reserved[8][i]) reserved[8][i] = true;
    if (!reserved[i][8]) reserved[i][8] = true;
    if (i < 8 && !reserved[8][size - 1 - i]) reserved[8][size - 1 - i] = true;
    if (i < 7 && !reserved[size - 1 - i][8]) reserved[size - 1 - i][8] = true;
  }

  // Reserve & write version info for versions 7..12
  if (version >= 7) {
    let v = version << 12;
    const g = 0x1f25;
    for (let i = 5; i >= 0; i--) {
      if ((v >>> (i + 12)) & 1) v ^= g << i;
    }
    const verBits = (version << 12) | v;
    for (let i = 0; i < 18; i++) {
      const dark = Boolean((verBits >>> i) & 1);
      const a = Math.floor(i / 3);
      const b = (i % 3) + size - 11;
      setFixed(a, b, dark);
      setFixed(b, a, dark);
    }
  }

  // Place data + ECC bits zigzag
  const bitStream: boolean[] = [];
  for (const w of codewords) {
    for (let b = 7; b >= 0; b--) bitStream.push(Boolean((w >>> b) & 1));
  }
  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (const c of [right, right - 1]) {
        if (!reserved[r][c]) {
          grid[r][c] = bitIdx < bitStream.length ? bitStream[bitIdx++] : false;
        }
      }
    }
    upward = !upward;
  }

  const maskFn = (m: number, r: number, c: number) => {
    switch (m) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    }
  };

  const applyFormat = (m: number, mat: boolean[][]) => {
    const rawFmt = (0b01 << 3) | m; // ECC L = 01
    let rem = rawFmt << 10;
    const g = 0x537;
    for (let i = 4; i >= 0; i--) {
      if ((rem >>> (i + 10)) & 1) rem ^= g << i;
    }
    const fmt = ((rawFmt << 10) | rem) ^ 0x5412;
    for (let i = 0; i <= 5; i++) mat[8][i] = Boolean((fmt >>> (14 - i)) & 1);
    mat[8][7] = Boolean((fmt >>> 8) & 1);
    mat[8][8] = Boolean((fmt >>> 7) & 1);
    mat[7][8] = Boolean((fmt >>> 6) & 1);
    for (let i = 0; i <= 5; i++) mat[5 - i][8] = Boolean((fmt >>> (5 - i)) & 1);
    for (let i = 0; i < 7; i++) mat[size - 1 - i][8] = Boolean((fmt >>> (14 - i)) & 1);
    for (let i = 0; i < 8; i++) mat[8][size - 8 + i] = Boolean((fmt >>> (7 - i)) & 1);
  };

  let bestPenalty = Infinity;
  let bestMat: boolean[][] = [];
  for (let m = 0; m < 8; m++) {
    const mat: boolean[][] = Array.from({ length: size }, (_, r) =>
      Array.from({ length: size }, (_, c) => {
        const val = Boolean(grid[r][c]);
        return reserved[r][c] ? val : val !== maskFn(m, r, c);
      }),
    );
    applyFormat(m, mat);

    let penalty = 0;
    for (let r = 0; r < size; r++) {
      let run = 1;
      for (let c = 1; c < size; c++) {
        if (mat[r][c] === mat[r][c - 1]) run++;
        else {
          if (run >= 5) penalty += 3 + (run - 5);
          run = 1;
        }
      }
      if (run >= 5) penalty += 3 + (run - 5);
    }
    for (let c = 0; c < size; c++) {
      let run = 1;
      for (let r = 1; r < size; r++) {
        if (mat[r][c] === mat[r - 1][c]) run++;
        else {
          if (run >= 5) penalty += 3 + (run - 5);
          run = 1;
        }
      }
      if (run >= 5) penalty += 3 + (run - 5);
    }
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const v = mat[r][c];
        if (v === mat[r + 1][c] && v === mat[r][c + 1] && v === mat[r + 1][c + 1]) penalty += 3;
      }
    }
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMat = mat;
    }
  }
  return bestMat;
}

/** Generate a self-contained inline SVG QR code for a URL or string. */
export function renderQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const { version, codewords } = encodeCodewords(bytes);
  return buildMatrix(version, codewords);
}

/** Render an inline SVG QR code styled with Jagro design tokens. */
export function renderQrSvg(text: string, label = "QR code for one-time upload link"): string {
  const matrix = renderQrMatrix(text);
  const n = matrix.length;
  const quiet = 4;
  const dim = n + quiet * 2;
  const parts: string[] = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c]) {
        parts.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" role="img" aria-label="${label.replace(/[&<>"]/g, "")}" shape-rendering="crispEdges" style="width:11rem;height:11rem;display:block;background:var(--paper);border:1px solid var(--line)"><path fill="var(--ink)" d="${parts.join("")}"/></svg>`;
}
