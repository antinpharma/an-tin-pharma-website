// Zero-dependency ISO/IEC 18004 QR Code generator (Byte mode, ECC Level H, Versions 1–16)
// + Canvas PNG renderer with optional centered brand logo for An Tin Pharma Seller Center.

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

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

// ISO/IEC 18004 Table 9 for Error Correction Level H (30% recovery — safe for centered logo).
// [version, ecPerBlock, g1Blocks, g1DataCw, g2Blocks, g2DataCw]
export const VERSION_SPEC_H = [
  null,
  [1, 17, 1, 9, 0, 0],
  [2, 28, 1, 16, 0, 0],
  [3, 22, 2, 13, 0, 0],
  [4, 16, 4, 9, 0, 0],
  [5, 22, 2, 11, 2, 12],
  [6, 28, 4, 15, 0, 0],
  [7, 26, 4, 13, 1, 14],
  [8, 26, 4, 14, 2, 15],
  [9, 24, 4, 12, 4, 13],
  [10, 28, 6, 15, 2, 16],
  [11, 24, 3, 12, 8, 13],
  [12, 28, 7, 14, 4, 15],
  [13, 22, 12, 11, 4, 12],
  [14, 24, 11, 12, 5, 13],
  [15, 24, 11, 12, 7, 13],
  [16, 30, 3, 15, 13, 16],
];

// ISO/IEC 18004 Annex E alignment pattern center coordinates for Versions 1–16.
const ALIGNMENT_COORDS = [
  null,
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
];

const MASK_FNS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

export function computeFormatBitsH(mask) {
  // ECC Level H indicator = 0b10 (2), mask = 0..7
  const data = (0b10 << 3) | (mask & 7);
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

export function computeVersionBits(version) {
  let rem = version << 12;
  for (let i = 17; i >= 12; i--) {
    if ((rem >> i) & 1) rem ^= 0x1f25 << (i - 12);
  }
  return (version << 12) | rem;
}

function pickVersion(byteLength) {
  for (let v = 1; v < VERSION_SPEC_H.length; v++) {
    const [, , g1, d1, g2, d2] = VERSION_SPEC_H[v];
    const totalDataBits = (g1 * d1 + g2 * d2) * 8;
    const headerBits = 4 + (v <= 9 ? 8 : 16);
    if (headerBits + byteLength * 8 <= totalDataBits) return v;
  }
  throw new Error('Nội dung mã QR vượt quá giới hạn cho phép.');
}

function encodeDataCodewords(bytes, version) {
  const [, ecPerBlock, g1, d1, g2, d2] = VERSION_SPEC_H[version];
  const totalDataCw = g1 * d1 + g2 * d2;
  const totalDataBits = totalDataCw * 8;
  const bits = [];
  const pushBits = (val, count) => {
    for (let i = count - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  // Mode: Byte (0100)
  pushBits(0b0100, 4);
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

  // Terminator (up to 4 zero bits)
  const term = Math.min(4, totalDataBits - bits.length);
  for (let i = 0; i < term; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataCw = new Uint8Array(totalDataCw);
  const usedBytes = bits.length / 8;
  for (let i = 0; i < usedBytes; i++) {
    let b = 0;
    for (let k = 0; k < 8; k++) b = (b << 1) | bits[i * 8 + k];
    dataCw[i] = b;
  }
  for (let i = usedBytes; i < totalDataCw; i++) {
    dataCw[i] = (i - usedBytes) % 2 === 0 ? 0xec : 0x11;
  }

  // Split into RS blocks and compute EC codewords
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (let b = 0; b < g1; b++) {
    const blk = dataCw.subarray(offset, offset + d1);
    offset += d1;
    dataBlocks.push(blk);
    ecBlocks.push(rsRemainder(blk, ecPerBlock));
  }
  for (let b = 0; b < g2; b++) {
    const blk = dataCw.subarray(offset, offset + d2);
    offset += d2;
    dataBlocks.push(blk);
    ecBlocks.push(rsRemainder(blk, ecPerBlock));
  }

  // Interleave data codewords, then EC codewords
  const maxDataLen = Math.max(d1, d2);
  const interleaved = [];
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) interleaved.push(blk[i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const ec of ecBlocks) {
      interleaved.push(ec[i]);
    }
  }
  return new Uint8Array(interleaved);
}

export function buildFunctionGrid(version) {
  const size = 17 + 4 * version;
  const modules = Array.from({length: size}, () => new Uint8Array(size));
  const isFunc = Array.from({length: size}, () => new Uint8Array(size));

  const setFunc = (r, c, dark) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    modules[r][c] = dark ? 1 : 0;
    isFunc[r][c] = 1;
  };

  // Finder patterns + 1-module white separators
  const placeFinder = (row, col) => {
    for (let dy = -1; dy <= 7; dy++) {
      for (let dx = -1; dx <= 7; dx++) {
        const r = row + dy;
        const c = col + dx;
        if (r < 0 || c < 0 || r >= size || c >= size) continue;
        const inOuter = dy >= 0 && dy <= 6 && dx >= 0 && dx <= 6;
        const border = dy === 0 || dy === 6 || dx === 0 || dx === 6;
        const core = dy >= 2 && dy <= 4 && dx >= 2 && dx <= 4;
        setFunc(r, c, inOuter && (border || core));
      }
    }
  };
  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const coords = ALIGNMENT_COORDS[version] || [];
  for (const rCenter of coords) {
    for (const cCenter of coords) {
      if (isFunc[rCenter][cCenter]) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const dist = Math.max(Math.abs(dy), Math.abs(dx));
          setFunc(rCenter + dy, cCenter + dx, dist !== 1);
        }
      }
    }
  }

  // Reserve format info areas + fixed dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i++) setFunc(8, size - 1 - i, false);
  for (let i = 0; i < 7; i++) setFunc(size - 1 - i, 8, false);
  setFunc(size - 8, 8, true); // Dark module

  // Version info (versions >= 7)
  if (version >= 7) {
    const vBits = computeVersionBits(version);
    for (let i = 0; i < 18; i++) {
      const bit = Boolean((vBits >> i) & 1);
      const a = Math.floor(i / 3);
      const b = i % 3;
      setFunc(a, size - 11 + b, bit);
      setFunc(size - 11 + b, a, bit);
    }
  }

  return {size, modules, isFunc};
}

function writeFormatInfo(modules, size, formatBits) {
  // Copy 1: around top-left finder
  const bit = idx => (formatBits >> idx) & 1;
  for (let i = 0; i <= 5; i++) modules[8][i] = bit(14 - i);
  modules[8][7] = bit(8);
  modules[8][8] = bit(7);
  modules[7][8] = bit(6);
  for (let i = 0; i <= 5; i++) modules[5 - i][8] = bit(5 - i);

  // Copy 2: bottom-left & top-right
  for (let i = 0; i < 7; i++) modules[size - 1 - i][8] = bit(14 - i);
  for (let i = 0; i < 8; i++) modules[8][size - 8 + i] = bit(7 - i);
}

function placeDataBits(modules, isFunc, size, codewords) {
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (isFunc[r][c]) continue;
        let dark = 0;
        if (bitIdx < totalBits) {
          dark = (codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        modules[r][c] = dark;
      }
    }
    upward = !upward;
  }
}

function scorePenalty(modules, size) {
  let penalty = 0;

  // Rule 1: 5+ consecutive same-color modules in rows/cols
  for (let r = 0; r < size; r++) {
    let runColor = modules[r][0];
    let runLen = 1;
    for (let c = 1; c < size; c++) {
      if (modules[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c++) {
    let runColor = modules[0][c];
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      if (modules[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 3: finder-like 1:1:3:1:1 patterns with 4-module light margin
  const p1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const p2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c <= size - 11; c++) {
      let m1 = true, m2 = true;
      for (let k = 0; k < 11; k++) {
        if (modules[r][c + k] !== p1[k]) m1 = false;
        if (modules[r][c + k] !== p2[k]) m2 = false;
      }
      if (m1 || m2) penalty += 40;
    }
  }
  for (let c = 0; c < size; c++) {
    for (let r = 0; r <= size - 11; r++) {
      let m1 = true, m2 = true;
      for (let k = 0; k < 11; k++) {
        if (modules[r + k][c] !== p1[k]) m1 = false;
        if (modules[r + k][c] !== p2[k]) m2 = false;
      }
      if (m1 || m2) penalty += 40;
    }
  }

  // Rule 4: balance of dark modules vs 50%
  let darkCount = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) darkCount += modules[r][c];
  }
  const percent = (darkCount * 100) / (size * size);
  const steps = Math.floor(Math.abs(percent - 50) / 5);
  penalty += steps * 10;

  return penalty;
}

export function generateQrMatrix(text) {
  const bytes = new TextEncoder().encode(String(text ?? ''));
  const version = pickVersion(bytes.length);
  const codewords = encodeDataCodewords(bytes, version);
  const {size, modules: base, isFunc} = buildFunctionGrid(version);
  placeDataBits(base, isFunc, size, codewords);

  let bestPenalty = Infinity;
  let bestModules = null;
  let bestMask = 0;

  for (let mask = 0; mask < 8; mask++) {
    const fn = MASK_FNS[mask];
    const candidate = base.map((row, r) => {
      const copy = new Uint8Array(row);
      for (let c = 0; c < size; c++) {
        if (!isFunc[r][c] && fn(r, c)) copy[c] ^= 1;
      }
      return copy;
    });
    writeFormatInfo(candidate, size, computeFormatBitsH(mask));
    const score = scorePenalty(candidate, size);
    if (score < bestPenalty) {
      bestPenalty = score;
      bestModules = candidate;
      bestMask = mask;
    }
  }

  return {version, size, mask: bestMask, modules: bestModules};
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load QR logo'));
    img.src = src;
  });
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawAnTinBrandMark(ctx, bx, by, badgeSize, scale) {
  const pad = Math.max(4, Math.round(badgeSize * 0.14));
  const inner = badgeSize - pad * 2;
  // Exact bounding box of An Tin Pharma's A+ mark in logo.svg: x in [24, 98] (w=74), y in [15, 61] (h=46)
  const unit = inner / 74;
  const ox = bx + pad - 24 * unit;
  const oy = by + pad + (inner - 46 * unit) / 2 - 15 * unit;

  ctx.save();
  drawRoundedRect(ctx, bx, by, badgeSize, badgeSize, Math.round(badgeSize * 0.2));
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.lineWidth = Math.max(2, Math.round(scale * 0.4));
  ctx.strokeStyle = '#ece3da';
  ctx.stroke();

  ctx.translate(ox, oy);
  ctx.scale(unit, unit);

  // Orange 'A' diagonal + vertical stem
  ctx.fillStyle = '#ea5a2a';
  ctx.beginPath();
  ctx.moveTo(24, 61);
  ctx.lineTo(50, 16);
  ctx.lineTo(72, 16);
  ctx.lineTo(49, 61);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(61, 15);
  ctx.lineTo(79, 15);
  ctx.lineTo(79, 40);
  ctx.lineTo(67, 40);
  ctx.closePath();
  ctx.fill();

  // Amber medical '+' cross
  ctx.fillStyle = '#ffb636';
  drawRoundedRect(ctx, 67, 40, 31, 11, 2);
  ctx.fill();
  drawRoundedRect(ctx, 77, 30, 11, 31, 2);
  ctx.fill();

  ctx.restore();
}

export async function renderQrToDataUrl(text, {
  size = 440,
  quietZone = 4,
  fg = '#111827',
  bg = '#ffffff',
  brandMark = true,
  logoSrc = '',
} = {}) {
  const {size: matrixSize, modules} = generateQrMatrix(text);
  const totalModules = matrixSize + quietZone * 2;
  const scale = Math.max(2, Math.floor(size / totalModules));
  const canvasSize = totalModules * scale;

  const canvas = document.createElement('canvas');
  canvas.width = canvasSize;
  canvas.height = canvasSize;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, canvasSize, canvasSize);

  ctx.fillStyle = fg;
  for (let r = 0; r < matrixSize; r++) {
    const row = modules[r];
    for (let c = 0; c < matrixSize; c++) {
      if (row[c]) {
        ctx.fillRect((c + quietZone) * scale, (r + quietZone) * scale, scale, scale);
      }
    }
  }

  const badgeSize = Math.round(canvasSize * 0.17);
  const bx = Math.round((canvasSize - badgeSize) / 2);
  const by = Math.round((canvasSize - badgeSize) / 2);

  if (brandMark) {
    drawAnTinBrandMark(ctx, bx, by, badgeSize, scale);
  } else if (logoSrc) {
    try {
      const img = await loadImage(logoSrc);
      const pad = Math.max(4, Math.round(badgeSize * 0.12));
      const box = badgeSize - pad * 2;
      const iw = img.naturalWidth || img.width || 1;
      const ih = img.naturalHeight || img.height || 1;
      const fit = Math.min(box / iw, box / ih);
      const dw = iw * fit;
      const dh = ih * fit;
      ctx.save();
      drawRoundedRect(ctx, bx, by, badgeSize, badgeSize, Math.round(badgeSize * 0.2));
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = Math.max(2, Math.round(scale * 0.4));
      ctx.strokeStyle = '#ece3da';
      ctx.stroke();
      ctx.drawImage(img, bx + pad + (box - dw) / 2, by + pad + (box - dh) / 2, dw, dh);
      ctx.restore();
    } catch {}
  }

  return canvas.toDataURL('image/png');
}
