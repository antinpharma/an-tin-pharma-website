import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateQrMatrix,
  computeFormatBitsH,
  computeVersionBits,
  VERSION_SPEC_H,
  buildFunctionGrid,
} from './qrcode.js';

// Independent GF(256) + Reed-Solomon Berlekamp-Massey + Chien + Forney decoder
// to prove our generated QR codes decode back to exact UTF-8 even with the center logo badge covering modules!
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(() => {
  let v = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = v;
    LOG[v] = i;
    v <<= 1;
    if (v & 0x100) v ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
const inv = a => EXP[255 - LOG[a]];

function polyEval(poly, x) {
  // poly[0] + poly[1]*x + poly[2]*x^2 + ...
  let y = 0;
  let xp = 1;
  for (let i = 0; i < poly.length; i++) {
    y ^= mul(poly[i], xp);
    xp = mul(xp, x);
  }
  return y;
}

function rsCorrectBlock(codeword, ecLen) {
  const n = codeword.length;
  // Codeword polynomial c(x) = cw[0]*x^(n-1) + cw[1]*x^(n-2) + ... + cw[n-1]
  const evalCw = x => {
    let acc = 0;
    for (let i = 0; i < n; i++) acc = mul(acc, x) ^ codeword[i];
    return acc;
  };
  const synd = new Uint8Array(ecLen);
  let hasErr = false;
  for (let i = 0; i < ecLen; i++) {
    synd[i] = evalCw(EXP[i]);
    if (synd[i] !== 0) hasErr = true;
  }
  if (!hasErr) return {corrected: new Uint8Array(codeword), errorsFixed: 0};

  // Berlekamp-Massey for error locator sigma(x) = 1 + s_1*x + ... + s_L*x^L
  let C = [1];
  let B = [1];
  let L = 0;
  let m = 1;
  let b = 1;
  for (let r = 0; r < ecLen; r++) {
    let d = synd[r];
    for (let i = 1; i <= L; i++) d ^= mul(C[i] || 0, synd[r - i]);
    if (d === 0) {
      m++;
    } else {
      const T = [...C];
      const coef = mul(d, inv(b));
      while (C.length < B.length + m) C.push(0);
      for (let i = 0; i < B.length; i++) C[i + m] ^= mul(coef, B[i]);
      if (2 * L <= r) {
        L = r + 1 - L;
        B = T;
        b = d;
        m = 1;
      } else {
        m++;
      }
    }
  }
  if (L > Math.floor(ecLen / 2)) throw new Error(`Too many RS errors: L=${L} > ${Math.floor(ecLen / 2)}`);

  // Chien search: roots of sigma(x) -> X_k^-1 -> error position in codeword
  const errPos = [];
  const errX = [];
  for (let i = 0; i < n; i++) {
    // Position i from MSB corresponds to power j = n - 1 - i, X = alpha^j, X^-1 = alpha^(255 - j)
    const j = n - 1 - i;
    const xInv = EXP[(255 - (j % 255)) % 255];
    if (polyEval(C, xInv) === 0) {
      errPos.push(i);
      errX.push(EXP[j % 255]);
    }
  }
  assert.equal(errPos.length, L, 'Chien search root count must match L');

  // Error evaluator Omega(x) = S(x) * sigma(x) mod x^ecLen
  const omega = new Uint8Array(ecLen);
  for (let i = 0; i < ecLen; i++) {
    for (let j = 0; j < C.length && i + j < ecLen; j++) {
      omega[i + j] ^= mul(synd[i], C[j]);
    }
  }

  // Formal derivative sigma'(x) in GF(2^m): odd terms of sigma
  const out = new Uint8Array(codeword);
  for (let idx = 0; idx < errPos.length; idx++) {
    const X = errX[idx];
    const xInv = inv(X);
    const num = mul(X, polyEval(omega, xInv)); // b=0 narrow-sense RS: e_k = X_k * Omega(X_k^-1) / sigma'(X_k^-1)
    let den = 0;
    let xInvPow = 1;
    for (let i = 1; i < C.length; i += 2) {
      den ^= mul(C[i], xInvPow);
      xInvPow = mul(xInvPow, mul(xInv, xInv));
    }
    out[errPos[idx]] ^= mul(num, inv(den));
  }

  // Re-verify all syndromes are 0 after correction
  for (let i = 0; i < ecLen; i++) {
    let acc = 0;
    for (let k = 0; k < n; k++) acc = mul(acc, EXP[i]) ^ out[k];
    assert.equal(acc, 0, `Syndrome ${i} non-zero after RS correction`);
  }
  return {corrected: out, errorsFixed: L};
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function decodeQrMatrix(modules, version) {
  const size = modules.length;
  // Read format bits from Copy 1 around top-left finder (never touched by center logo!)
  let fmtBits = 0;
  const pushFmt = b => { fmtBits = (fmtBits << 1) | (b & 1); };
  for (let i = 0; i <= 5; i++) pushFmt(modules[8][i]);
  pushFmt(modules[8][7]);
  pushFmt(modules[8][8]);
  pushFmt(modules[7][8]);
  for (let i = 0; i <= 5; i++) pushFmt(modules[5 - i][8]);

  const unmaskedFmt = fmtBits ^ 0x5412;
  const eccIndicator = (unmaskedFmt >> 13) & 0b11;
  assert.equal(eccIndicator, 0b10, 'Format info must indicate ECC Level H');
  const mask = (unmaskedFmt >> 10) & 0b111;
  const maskFn = MASKS[mask];

  const {isFunc} = buildFunctionGrid(version);
  const [, ecPerBlock, g1, d1, g2, d2] = VERSION_SPEC_H[version];
  const totalCw = g1 * (d1 + ecPerBlock) + g2 * (d2 + ecPerBlock);

  // Extract raw zigzag bits and unmask
  const rawBits = [];
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (isFunc[r][c]) continue;
        const bit = modules[r][c] ^ (maskFn(r, c) ? 1 : 0);
        rawBits.push(bit);
      }
    }
    upward = !upward;
  }

  const interleaved = new Uint8Array(totalCw);
  for (let i = 0; i < totalCw; i++) {
    let byte = 0;
    for (let k = 0; k < 8; k++) byte = (byte << 1) | rawBits[i * 8 + k];
    interleaved[i] = byte;
  }

  // De-interleave RS blocks
  const numBlocks = g1 + g2;
  const dataBlocks = Array.from({length: numBlocks}, (_, idx) => new Uint8Array(idx < g1 ? d1 : d2));
  const ecBlocks = Array.from({length: numBlocks}, () => new Uint8Array(ecPerBlock));
  let ptr = 0;
  const maxD = Math.max(d1, d2);
  for (let col = 0; col < maxD; col++) {
    for (let b = 0; b < numBlocks; b++) {
      if (col < dataBlocks[b].length) dataBlocks[b][col] = interleaved[ptr++];
    }
  }
  for (let col = 0; col < ecPerBlock; col++) {
    for (let b = 0; b < numBlocks; b++) {
      ecBlocks[b][col] = interleaved[ptr++];
    }
  }

  // Run RS error correction on every block and concatenate data codewords
  const allData = [];
  let totalErrorsFixed = 0;
  for (let b = 0; b < numBlocks; b++) {
    const full = new Uint8Array(dataBlocks[b].length + ecPerBlock);
    full.set(dataBlocks[b], 0);
    full.set(ecBlocks[b], dataBlocks[b].length);
    const {corrected, errorsFixed} = rsCorrectBlock(full, ecPerBlock);
    totalErrorsFixed += errorsFixed;
    for (let i = 0; i < dataBlocks[b].length; i++) allData.push(corrected[i]);
  }

  // Parse Byte-mode bitstream
  const dataBits = [];
  for (const byte of allData) {
    for (let k = 7; k >= 0; k--) dataBits.push((byte >> k) & 1);
  }
  let bp = 0;
  const readBits = n => {
    let val = 0;
    for (let i = 0; i < n; i++) val = (val << 1) | dataBits[bp++];
    return val;
  };
  const mode = readBits(4);
  assert.equal(mode, 0b0100, 'Expected Byte mode (0100)');
  const byteLen = readBits(version <= 9 ? 8 : 16);
  const outBytes = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i++) outBytes[i] = readBits(8);
  return {text: new TextDecoder().decode(outBytes), totalErrorsFixed};
}

test('QR format & version BCH/Golay codewords match ISO/IEC 18004 reference vectors', () => {
  // ISO/IEC 18004 Table C.1: ECC Level H (10), Mask 0 (000) -> 001011010001001 = 0x1689
  assert.equal(computeFormatBitsH(0), 0x1689);
  // ISO/IEC 18004 Annex D: Version 7 -> 000111 110010010100 = 0x07C94
  assert.equal(computeVersionBits(7), 0x07c94);
});

test('generateQrMatrix decodes back to exact referral URL both clean and with 17% center logo badge obstructing modules', () => {
  const url = 'https://antinpharma.vn/?referCode=ATM583AP2A&utm_source=seller_center&utm_medium=referral_link&utm_campaign=seller_affiliate&utm_term=202701';
  const qr = generateQrMatrix(url);

  assert.ok(qr.version >= 10 && qr.version <= 16);
  assert.equal(qr.size, 17 + 4 * qr.version);

  // 1. Clean QR decodes back to exact URL with 0 RS errors
  const cleanDecoded = decodeQrMatrix(qr.modules, qr.version);
  assert.equal(cleanDecoded.text, url);
  assert.equal(cleanDecoded.totalErrorsFixed, 0);

  // 2. Simulate the 17% centered white brand-mark badge (plus 1-module margin) wiping/inverting EVERY module under it!
  const quietTotal = qr.size + 8; // quietZone = 4 on each side
  const badgeModules = Math.ceil(quietTotal * 0.17) + 1;
  const start = Math.floor((qr.size - badgeModules) / 2);
  const end = start + badgeModules;
  const damaged = qr.modules.map((row, r) => {
    const copy = new Uint8Array(row);
    if (r >= start && r < end) {
      for (let c = start; c < end; c++) {
        copy[c] ^= 1; // Worst-case: flip every single bit under the logo!
      }
    }
    return copy;
  });

  const logoDecoded = decodeQrMatrix(damaged, qr.version);
  assert.equal(logoDecoded.text, url);
  assert.ok(logoDecoded.totalErrorsFixed > 0, 'Logo damage should require RS correction and succeed cleanly');
});
