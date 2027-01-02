import test from 'node:test';
import assert from 'node:assert/strict';
import {generateQrMatrix, computeFormatBitsH, computeVersionBits} from './qrcode.js';

test('QR format & version BCH/Golay codewords match ISO/IEC 18004 reference vectors', () => {
  // ISO/IEC 18004 Table C.1: ECC Level H (10), Mask 0 (000) -> 001011010001001 = 0x1689
  assert.equal(computeFormatBitsH(0), 0x1689);
  // ISO/IEC 18004 Annex D: Version 7 -> 000111 110010010100 = 0x07C94
  assert.equal(computeVersionBits(7), 0x07c94);
});

test('generateQrMatrix produces structurally valid ECC-H QR matrix for full affiliate referral URL', () => {
  const url = 'https://antinpharma.vn/?referCode=AT7K9M2P4X&utm_source=seller_center&utm_medium=referral_link&utm_campaign=seller_affiliate&utm_term=202701';
  const qr = generateQrMatrix(url);

  assert.ok(qr.version >= 10 && qr.version <= 16);
  assert.equal(qr.size, 17 + 4 * qr.version);
  assert.equal(qr.modules.length, qr.size);
  for (const row of qr.modules) assert.equal(row.length, qr.size);

  // Verify 7x7 finder patterns at all 3 corners
  const checkFinder = (r0, c0) => {
    for (let dy = 0; dy < 7; dy++) {
      for (let dx = 0; dx < 7; dx++) {
        const expected = (dy === 0 || dy === 6 || dx === 0 || dx === 6 || (dy >= 2 && dy <= 4 && dx >= 2 && dx <= 4)) ? 1 : 0;
        assert.equal(qr.modules[r0 + dy][c0 + dx], expected, `finder(${r0},${c0}) at (${dy},${dx})`);
      }
    }
  };
  checkFinder(0, 0);
  checkFinder(0, qr.size - 7);
  checkFinder(qr.size - 7, 0);

  // Verify alternating timing patterns
  for (let i = 8; i < qr.size - 8; i++) {
    assert.equal(qr.modules[6][i], i % 2 === 0 ? 1 : 0);
    assert.equal(qr.modules[i][6], i % 2 === 0 ? 1 : 0);
  }

  // Verify fixed dark module at (size - 8, 8)
  assert.equal(qr.modules[qr.size - 8][8], 1);

  // Verify both copies of 15-bit format info match computeFormatBitsH(qr.mask)
  const expectedFmt = computeFormatBitsH(qr.mask);
  const bit = idx => (expectedFmt >> idx) & 1;
  for (let i = 0; i <= 5; i++) assert.equal(qr.modules[8][i], bit(14 - i));
  assert.equal(qr.modules[8][7], bit(8));
  assert.equal(qr.modules[8][8], bit(7));
  assert.equal(qr.modules[7][8], bit(6));
  for (let i = 0; i <= 5; i++) assert.equal(qr.modules[5 - i][8], bit(5 - i));
  for (let i = 0; i < 7; i++) assert.equal(qr.modules[qr.size - 1 - i][8], bit(14 - i));
  for (let i = 0; i < 8; i++) assert.equal(qr.modules[8][qr.size - 8 + i], bit(7 - i));

  // Verify version info blocks (version >= 7)
  const expectedVer = computeVersionBits(qr.version);
  for (let i = 0; i < 18; i++) {
    const b = (expectedVer >> i) & 1;
    const r = Math.floor(i / 3);
    const c = i % 3;
    assert.equal(qr.modules[r][qr.size - 11 + c], b);
    assert.equal(qr.modules[qr.size - 11 + c][r], b);
  }
});
