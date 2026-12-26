/**
 * Pure-TypeScript offline ISO/IEC 18004 QR Code encoder & SVG renderer.
 * Zero external dependencies, zero innerHTML, deterministic output.
 * Supports Byte mode (UTF-8) across Versions 1–10 (Error Correction Level M, up to 213 bytes).
 */

export interface QrMatrix {
  version: number;
  size: number;
  modules: boolean[][];
}

export interface QrSvgOptions {
  /** Rendered width/height in px (default: 240). */
  size?: number;
  /** Quiet zone margin in modules (default: 4, per ISO/IEC 18004). */
  quietZone?: number;
  /** Foreground module color (default: "#0f172a"). */
  darkColor?: string;
  /** Background color (default: "#ffffff"). */
  lightColor?: string;
  /** Accessible label for the SVG element. */
  ariaLabel?: string;
}

interface VersionSpec {
  version: number;
  totalCodewords: number;
  ecPerBlock: number;
  g1Blocks: number;
  g1Data: number;
  g2Blocks: number;
  g2Data: number;
  alignmentCoords: number[];
}

// ISO/IEC 18004 Table 9 — Error Correction Level M, Versions 1..10
const VERSION_SPECS_M: VersionSpec[] = [
  { version: 1, totalCodewords: 26, ecPerBlock: 10, g1Blocks: 1, g1Data: 16, g2Blocks: 0, g2Data: 0, alignmentCoords: [] },
  { version: 2, totalCodewords: 44, ecPerBlock: 16, g1Blocks: 1, g1Data: 28, g2Blocks: 0, g2Data: 0, alignmentCoords: [6, 18] },
  { version: 3, totalCodewords: 70, ecPerBlock: 26, g1Blocks: 1, g1Data: 44, g2Blocks: 0, g2Data: 0, alignmentCoords: [6, 22] },
  { version: 4, totalCodewords: 100, ecPerBlock: 18, g1Blocks: 2, g1Data: 32, g2Blocks: 0, g2Data: 0, alignmentCoords: [6, 26] },
  { version: 5, totalCodewords: 134, ecPerBlock: 24, g1Blocks: 2, g1Data: 43, g2Blocks: 0, g2Data: 0, alignmentCoords: [6, 30] },
  { version: 6, totalCodewords: 172, ecPerBlock: 16, g1Blocks: 4, g1Data: 27, g2Blocks: 0, g2Data: 0, alignmentCoords: [6, 34] },
  { version: 7, totalCodewords: 196, ecPerBlock: 18, g1Blocks: 4, g1Data: 31, g2Blocks: 0, g2Data: 0, alignmentCoords: [6, 22, 38] },
  { version: 8, totalCodewords: 242, ecPerBlock: 22, g1Blocks: 2, g1Data: 38, g2Blocks: 2, g2Data: 39, alignmentCoords: [6, 24, 42] },
  { version: 9, totalCodewords: 292, ecPerBlock: 22, g1Blocks: 3, g1Data: 36, g2Blocks: 2, g2Data: 37, alignmentCoords: [6, 26, 46] },
  { version: 10, totalCodewords: 346, ecPerBlock: 26, g1Blocks: 4, g1Data: 43, g2Blocks: 1, g2Data: 44, alignmentCoords: [6, 28, 50] },
];

// GF(256) with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(data.length + ecCount);
  res.set(data, 0);
  for (let i = 0; i < data.length; i += 1) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j += 1) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

function selectVersion(byteLength: number): VersionSpec {
  for (const spec of VERSION_SPECS_M) {
    const dataCapacity = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data;
    const charCountBits = spec.version <= 9 ? 8 : 16;
    const headerBits = 4 + charCountBits; // Mode (4) + Char count
    const availableDataBytes = Math.floor((dataCapacity * 8 - headerBits) / 8);
    if (byteLength <= availableDataBytes) {
      return spec;
    }
  }
  throw new Error(`QR payload too large (${byteLength} bytes; max 213 bytes for Version 10-M)`);
}

function buildDataCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const dataCapacity = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data;
  const totalBits = dataCapacity * 8;
  const bits: number[] = [];

  const pushBits = (value: number, count: number): void => {
    for (let i = count - 1; i >= 0; i -= 1) {
      bits.push((value >> i) & 1);
    }
  };

  // Byte mode indicator: 0100
  pushBits(0b0100, 4);
  const charCountBits = spec.version <= 9 ? 8 : 16;
  pushBits(bytes.length, charCountBits);
  for (const b of bytes) {
    pushBits(b, 8);
  }

  // Terminator (up to 4 zero bits)
  const terminatorLen = Math.min(4, totalBits - bits.length);
  pushBits(0, terminatorLen);

  // Pad to byte boundary
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  // Pad bytes alternating 0xEC and 0x11
  const out = new Uint8Array(dataCapacity);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let b = 0; b < 8; b += 1) {
      val = (val << 1) | bits[i + b];
    }
    out[byteIdx++] = val;
  }

  let padToggle = true;
  while (byteIdx < dataCapacity) {
    out[byteIdx++] = padToggle ? 0xec : 0x11;
    padToggle = !padToggle;
  }
  return out;
}

function interleaveBlocks(data: Uint8Array, spec: VersionSpec): Uint8Array {
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;

  for (let i = 0; i < spec.g1Blocks; i += 1) {
    const block = data.slice(offset, offset + spec.g1Data);
    offset += spec.g1Data;
    dataBlocks.push(block);
    ecBlocks.push(rsComputeEc(block, spec.ecPerBlock));
  }
  for (let i = 0; i < spec.g2Blocks; i += 1) {
    const block = data.slice(offset, offset + spec.g2Data);
    offset += spec.g2Data;
    dataBlocks.push(block);
    ecBlocks.push(rsComputeEc(block, spec.ecPerBlock));
  }

  const out: number[] = [];
  const maxDataLen = Math.max(spec.g1Data, spec.g2Data);
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const block of dataBlocks) {
      if (i < block.length) out.push(block[i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (const ec of ecBlocks) {
      out.push(ec[i]);
    }
  }
  return new Uint8Array(out);
}

function placeFinderPattern(modules: boolean[][], reserved: boolean[][], row: number, col: number): void {
  const size = modules.length;
  for (let dr = -1; dr <= 7; dr += 1) {
    for (let dc = -1; dc <= 7; dc += 1) {
      const r = row + dr;
      const c = col + dc;
      if (r < 0 || r >= size || c < 0 || c >= size) continue;
      reserved[r][c] = true;
      const inOuter = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const inInner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      modules[r][c] = inBox && (inOuter || inInner);
    }
  }
}

function placeAlignmentPattern(modules: boolean[][], reserved: boolean[][], centerR: number, centerC: number): void {
  for (let dr = -2; dr <= 2; dr += 1) {
    for (let dc = -2; dc <= 2; dc += 1) {
      const r = centerR + dr;
      const c = centerC + dc;
      reserved[r][c] = true;
      const isEdge = Math.abs(dr) === 2 || Math.abs(dc) === 2;
      const isCenter = dr === 0 && dc === 0;
      modules[r][c] = isEdge || isCenter;
    }
  }
}

function computeFormatBits(maskPattern: number): number {
  // Error correction level M = 0b00
  const data = (0b00 << 3) | maskPattern;
  let rem = data << 10;
  const poly = 0x537;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >> i) & 1) {
      rem ^= poly << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionBits(version: number): number {
  let rem = version << 12;
  const poly = 0x1f25;
  for (let i = 17; i >= 12; i -= 1) {
    if ((rem >> i) & 1) {
      rem ^= poly << (i - 12);
    }
  }
  return (version << 12) | rem;
}

function placeFormatAndVersion(modules: boolean[][], reserved: boolean[][], version: number, maskPattern: number): void {
  const size = modules.length;
  const fmt = computeFormatBits(maskPattern);

  for (let i = 0; i < 15; i += 1) {
    const bit = ((fmt >> i) & 1) === 1;
    // Top-left horizontal & vertical (skipping timing pattern row/col 6)
    if (i < 6) {
      modules[8][i] = bit;
      reserved[8][i] = true;
    } else if (i < 8) {
      modules[8][i + 1] = bit;
      reserved[8][i + 1] = true;
    } else if (i === 8) {
      modules[7][8] = bit;
      reserved[7][8] = true;
    } else {
      modules[14 - i][8] = bit;
      reserved[14 - i][8] = true;
    }

    // Bottom-left & top-right
    if (i < 8) {
      modules[8][size - 1 - i] = bit;
      reserved[8][size - 1 - i] = true;
    } else {
      modules[size - 15 + i][8] = bit;
      reserved[size - 15 + i][8] = true;
    }
  }
  // Dark module
  modules[4 * version + 9][8] = true;
  reserved[4 * version + 9][8] = true;

  if (version >= 7) {
    const verBits = computeVersionBits(version);
    for (let i = 0; i < 18; i += 1) {
      const bit = ((verBits >> i) & 1) === 1;
      const r = Math.floor(i / 3);
      const c = size - 11 + (i % 3);
      modules[r][c] = bit;
      reserved[r][c] = true;
      modules[c][r] = bit;
      reserved[c][r] = true;
    }
  }
}

function maskCondition(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function computePenalty(modules: boolean[][]): number {
  const size = modules.length;
  let penalty = 0;

  // Rule 1: 5+ consecutive same-color modules in row or column
  for (let r = 0; r < size; r += 1) {
    let runRow = 1;
    let runCol = 1;
    for (let c = 1; c < size; c += 1) {
      if (modules[r][c] === modules[r][c - 1]) {
        runRow += 1;
      } else {
        if (runRow >= 5) penalty += 3 + (runRow - 5);
        runRow = 1;
      }
      if (modules[c][r] === modules[c - 1][r]) {
        runCol += 1;
      } else {
        if (runCol >= 5) penalty += 3 + (runCol - 5);
        runCol = 1;
      }
    }
    if (runRow >= 5) penalty += 3 + (runRow - 5);
    if (runCol >= 5) penalty += 3 + (runCol - 5);
  }

  // Rule 2: 2x2 same-color blocks
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = modules[r][c];
      if (modules[r][c + 1] === v && modules[r + 1][c] === v && modules[r + 1][c + 1] === v) {
        penalty += 3;
      }
    }
  }

  // Rule 4: proportion of dark modules
  let dark = 0;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (modules[r][c]) dark += 1;
    }
  }
  const percent = (dark * 100) / (size * size);
  const k = Math.floor(Math.abs(percent - 50) / 5);
  penalty += k * 10;

  return penalty;
}

/**
 * Encode any UTF-8 string into a QR code boolean matrix (ISO/IEC 18004, EC Level M).
 */
export function encodeQrMatrix(text: string): QrMatrix {
  if (!text || text.length === 0) {
    throw new Error("QR payload cannot be empty");
  }
  const bytes = new TextEncoder().encode(text);
  const spec = selectVersion(bytes.length);
  const size = 21 + 4 * (spec.version - 1);

  const data = buildDataCodewords(bytes, spec);
  const codewords = interleaveBlocks(data, spec);

  const baseModules: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const reserved: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));

  // Finder patterns
  placeFinderPattern(baseModules, reserved, 0, 0);
  placeFinderPattern(baseModules, reserved, 0, size - 7);
  placeFinderPattern(baseModules, reserved, size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    const dark = i % 2 === 0;
    baseModules[6][i] = dark;
    reserved[6][i] = true;
    baseModules[i][6] = dark;
    reserved[i][6] = true;
  }

  // Alignment patterns
  const coords = spec.alignmentCoords;
  for (const r of coords) {
    for (const c of coords) {
      if (!reserved[r][c]) {
        placeAlignmentPattern(baseModules, reserved, r, c);
      }
    }
  }

  // Reserve format/version cells before data placement
  placeFormatAndVersion(baseModules, reserved, spec.version, 0);

  // Place data bits in upward/downward zigzag
  let bitIndex = 0;
  const totalDataBits = codewords.length * 8;
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1; // Skip vertical timing column
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc += 1) {
        const c = col - dc;
        if (reserved[r][c]) continue;
        let bit = false;
        if (bitIndex < totalDataBits) {
          const cw = codewords[Math.floor(bitIndex / 8)];
          bit = ((cw >> (7 - (bitIndex % 8))) & 1) === 1;
          bitIndex += 1;
        }
        baseModules[r][c] = bit;
      }
    }
    upward = !upward;
  }

  // Evaluate all 8 masks and pick the lowest-penalty mask
  let bestMask = 0;
  let bestPenalty = Number.POSITIVE_INFINITY;
  let bestModules = baseModules;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = baseModules.map((row, r) =>
      row.map((val, c) => (reserved[r][c] ? val : val !== maskCondition(mask, r, c)))
    );
    placeFormatAndVersion(candidate, reserved, spec.version, mask);
    const penalty = computePenalty(candidate);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMask = mask;
      bestModules = candidate;
    }
  }

  // Ensure format/version reflects bestMask
  placeFormatAndVersion(bestModules, reserved, spec.version, bestMask);

  return {
    version: spec.version,
    size,
    modules: bestModules,
  };
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Render an offline SVG QR code string (safe for <img src="data:image/svg+xml;..."> or direct JSX).
 */
export function renderQrSvg(text: string, options: QrSvgOptions = {}): string {
  const {
    size = 240,
    quietZone = 4,
    darkColor = "#0f172a",
    lightColor = "#ffffff",
    ariaLabel = "QR pairing code",
  } = options;

  const matrix = encodeQrMatrix(text);
  const totalModules = matrix.size + quietZone * 2;
  const rects: string[] = [];

  for (let r = 0; r < matrix.size; r += 1) {
    for (let c = 0; c < matrix.size; c += 1) {
      if (matrix.modules[r][c]) {
        rects.push(`<rect x="${c + quietZone}" y="${r + quietZone}" width="1" height="1" />`);
      }
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalModules} ${totalModules}" width="${size}" height="${size}" shape-rendering="crispEdges" role="img" aria-label="${escapeXmlAttr(ariaLabel)}">`,
    `<rect width="${totalModules}" height="${totalModules}" fill="${escapeXmlAttr(lightColor)}" />`,
    `<g fill="${escapeXmlAttr(darkColor)}">${rects.join("")}</g>`,
    `</svg>`,
  ].join("");
}

/**
 * Convenience helper returning a data URL for <img src={...} /> without using innerHTML.
 */
export function renderQrSvgDataUrl(text: string, options: QrSvgOptions = {}): string {
  const svg = renderQrSvg(text, options);
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}
