// Zero-dependency spreadsheet parser (.xlsx, .csv, .tsv, .json) & Thuocsi Seller Center mapper.

const decoder = new TextDecoder('utf-8');

export function stripAccents(value = '') {
  return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().trim();
}

function decodeXmlEntities(str = '') {
  return str.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, entity) => {
    if (entity === 'amp') return '&';
    if (entity === 'lt') return '<';
    if (entity === 'gt') return '>';
    if (entity === 'quot') return '"';
    if (entity === 'apos') return "'";
    if (entity.startsWith('#x')) return String.fromCodePoint(parseInt(entity.slice(2), 16));
    if (entity.startsWith('#')) return String.fromCodePoint(parseInt(entity.slice(1), 10));
    return _;
  });
}

function colRefToIndex(ref) {
  const letters = (ref || '').match(/^([A-Z]+)/i)?.[1]?.toUpperCase() || '';
  let index = 0;
  for (let i = 0; i < letters.length; i++) {
    index = index * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, index - 1);
}

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Trình duyệt chưa hỗ trợ giải nén .xlsx trực tiếp. Vui lòng xuất sang CSV hoặc dùng Chrome/Edge mới.');
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

async function readZipEntries(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocdOffset = -1;
  const searchStart = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= searchStart; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('File không phải định dạng Excel .xlsx hợp lệ.');
  const cdCount = view.getUint16(eocdOffset + 10, true);
  let offset = view.getUint32(eocdOffset + 16, true);
  const entries = new Map();

  for (let i = 0; i < cdCount && offset + 46 <= bytes.length; i++) {
    if (view.getUint32(offset, true) !== 0x02014b50) break;
    const method = view.getUint16(offset + 10, true);
    const compSize = view.getUint32(offset + 20, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
    offset += 46 + nameLen + extraLen + commentLen;

    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) continue;
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const slice = bytes.subarray(dataStart, dataStart + compSize);
    entries.set(name, {method, slice});
  }

  return {
    async readText(name) {
      const entry = entries.get(name);
      if (!entry) return null;
      const raw = entry.method === 0 ? entry.slice : entry.method === 8 ? await inflateRaw(entry.slice) : null;
      if (!raw) throw new Error(`Phương thức nén ZIP không được hỗ trợ (${entry.method}).`);
      return decoder.decode(raw);
    },
    names: [...entries.keys()],
  };
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  const strings = [];
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let match;
  while ((match = siRegex.exec(xml))) {
    const inner = match[1];
    const parts = [];
    const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let tMatch;
    while ((tMatch = tRegex.exec(inner))) {
      parts.push(decodeXmlEntities(tMatch[1]));
    }
    strings.push(parts.join(''));
  }
  return strings;
}

function parseWorksheetXml(xml, sharedStrings) {
  const rows = [];
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch;
  while ((rowMatch = rowRegex.exec(xml))) {
    const rowInner = rowMatch[1];
    const row = [];
    const cellRegex = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cellMatch;
    while ((cellMatch = cellRegex.exec(rowInner))) {
      const attrs = cellMatch[1] || '';
      const body = cellMatch[2] || '';
      const ref = attrs.match(/\br="([^"]+)"/)?.[1] || '';
      const type = attrs.match(/\bt="([^"]+)"/)?.[1] || '';
      const colIndex = ref ? colRefToIndex(ref) : row.length;

      let value = '';
      if (type === 's') {
        const idx = Number.parseInt(body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)?.[1] || '', 10);
        value = Number.isInteger(idx) ? (sharedStrings[idx] ?? '') : '';
      } else if (type === 'inlineStr') {
        const parts = [];
        const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tMatch;
        while ((tMatch = tRegex.exec(body))) parts.push(decodeXmlEntities(tMatch[1]));
        value = parts.join('');
      } else if (type === 'b') {
        value = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)?.[1] === '1' ? 'TRUE' : 'FALSE';
      } else {
        const raw = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)?.[1];
        value = raw !== undefined ? decodeXmlEntities(raw) : '';
      }
      while (row.length < colIndex) row.push('');
      row[colIndex] = value;
    }
    if (row.some(cell => String(cell ?? '').trim() !== '')) rows.push(row);
  }
  return rows;
}

export async function parseXlsx(buffer, {sheetIndex = 0} = {}) {
  const zip = await readZipEntries(buffer);
  const sharedStrings = parseSharedStrings(await zip.readText('xl/sharedStrings.xml'));
  const targetNum = Math.max(1, Number(sheetIndex) + 1);
  const exactRegex = new RegExp(`^xl\\/worksheets\\/sheet${targetNum}\\.xml$`, 'i');
  const sheetPath = zip.names.find(n => exactRegex.test(n))
    || zip.names.find(n => /^xl\/worksheets\/sheet\d+\.xml$/i.test(n));
  if (!sheetPath) throw new Error('Không tìm thấy trang tính nào trong file .xlsx.');
  const sheetXml = await zip.readText(sheetPath);
  const matrix = parseWorksheetXml(sheetXml, sharedStrings);
  return matrixToTable(matrix);
}

export function parseCsv(text) {
  const clean = String(text ?? '').replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/).find(line => line.trim()) || '';
  const tabCount = (firstLine.match(/\t/g) || []).length;
  const semiCount = (firstLine.match(/;/g) || []).length;
  const commaCount = (firstLine.match(/,/g) || []).length;
  const delimiter = tabCount >= Math.max(semiCount, commaCount) && tabCount > 0
    ? '\t' : semiCount > commaCount ? ';' : ',';

  const matrix = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else cell += ch;
    } else if (ch === '"' && !cell) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some(v => v.trim() !== '')) matrix.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    if (row.some(v => v.trim() !== '')) matrix.push(row);
  }
  return matrixToTable(matrix);
}

export function parseJsonTable(text) {
  const parsed = JSON.parse(String(text ?? ''));
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.data) ? parsed.data
    : Array.isArray(parsed?.items) ? parsed.items
    : Array.isArray(parsed?.products) ? parsed.products
    : Array.isArray(parsed?.result) ? parsed.result
    : null;
  if (!list || !list.length) throw new Error('JSON không chứa danh sách sản phẩm hợp lệ.');
  const flatRows = list.filter(item => item && typeof item === 'object').map(item => {
    const out = {};
    for (const [k, v] of Object.entries(item)) {
      if (v === null || v === undefined) out[k] = '';
      else if (Array.isArray(v)) out[k] = typeof v[0] === 'string' ? v[0] : JSON.stringify(v);
      else if (typeof v === 'object') out[k] = v.name || v.label || v.value || JSON.stringify(v);
      else out[k] = String(v);
    }
    return out;
  });
  const headers = [...new Set(flatRows.flatMap(r => Object.keys(r)))];
  return {headers, rows: flatRows};
}

export function matrixToTable(matrix) {
  if (!Array.isArray(matrix) || !matrix.length) return {headers: [], rows: []};
  // Detect header row (handles Data san where row 1 is "Update: 11h..." and row 2 is headers!)
  let headerIdx = 0;
  for (let i = 0; i < Math.min(5, matrix.length); i++) {
    const nonEmpty = matrix[i].filter(c => String(c ?? '').trim() !== '').length;
    if (nonEmpty >= 3) { headerIdx = i; break; }
  }
  const rawHeaders = matrix[headerIdx].map((h, idx) => String(h ?? '').trim() || `Cột ${idx + 1}`);
  const seen = new Map();
  const headers = rawHeaders.map(h => {
    const count = seen.get(h) || 0;
    seen.set(h, count + 1);
    return count ? `${h} (${count + 1})` : h;
  });
  const rows = [];
  for (let i = headerIdx + 1; i < matrix.length; i++) {
    const line = matrix[i];
    if (!line.some(c => String(c ?? '').trim() !== '')) continue;
    const obj = {};
    headers.forEach((h, idx) => { obj[h] = String(line[idx] ?? '').trim(); });
    rows.push(obj);
  }
  return {headers, rows};
}

export function detectHeaderMapping(headers = []) {
  const norm = headers.map(h => ({raw: h, key: stripAccents(h).replace(/[^a-z0-9]+/g, ' ').trim()}));
  const pick = patterns => {
    for (const pattern of patterns) {
      const found = norm.find(h => pattern.test(h.key));
      if (found) return found.raw;
    }
    return '';
  };
  return {
    productId: pick([/^product id$/, /^id san pham$/, /^productid$/, /^id$/, /^ma san pham$/, /^ma sp$/]),
    skuCode: pick([/^sku$/, /^sku code$/, /^ma sku$/, /^ma hang$/, /^code$/]),
    name: pick([/^product name$/, /^ten san pham/, /^ten thuoc/, /^name$/, /^title$/]),
    brand: pick([/^brand$/, /^nha san xuat$/, /^hang/, /^thuong hieu$/, /^manufacturer$/]),
    category: pick([/^product category$/, /^danh muc$/, /^nganh hang$/, /^phan loai$/, /^category$/]),
    spec: pick([/^quy cach/, /^spec$/, /^packing$/, /^don vi$/]),
    price: pick([/^gia ban cai dat$/, /^gia hien thi/, /^retail price/, /^gia ban$/, /^selling price$/, /^price$/, /^gia$/]),
    refPrice: pick([/^gia tham chieu$/, /^gia ban goi y$/, /^reference price$/]),
    region: pick([/^sales region code$/, /^vung ban$/, /^khu vuc/, /^mien$/, /^region$/]),
    status: pick([/^trang thai$/, /^status$/, /^tinh trang$/]),
    stock: pick([/^ton kha dung$/, /^ton kho$/, /^stock$/, /^available stock$/, /^so luong ton$/]),
    active: pick([/^hoat chat/, /^active$/, /^thanh phan/, /^ingredient/]),
    indication: pick([/^chi dinh/, /^cong dung/, /^indication$/, /^mo ta$/]),
    image: pick([/^link anh/, /^image url$/, /^hinh anh$/, /^hinh san pham$/, /^image$/, /^thumbnail$/]),
    regNumber: pick([/^so dang ky$/, /^reg number$/, /^sdk$/]),
    origin: pick([/^xuat xu$/, /^origin$/, /^nuoc san xuat$/]),
  };
}

function isSouthRegion(regionValue) {
  const k = stripAccents(regionValue);
  if (!k) return true;
  if (/(mien\s*bac|bac\s*bo|mienbac|^mb$|^hn$|ha\s*noi|mien\s*trung|trung\s*bo|mientrung|^mt$)/.test(k)) return false;
  if (/(mien\s*nam|nam\s*bo|miennam|^mn$|^hcm$|ho\s*chi\s*minh|binh\s*duong|^bd$|toan\s*quoc|all)/.test(k)) return true;
  return true;
}

function parseRawPrice(raw, multiplier = 1) {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  if (/^li[eê]n\s*h[eệ]$/i.test(text)) return 'Liên hệ';
  const cleaned = text.replace(/\s*(?:đ|₫|vnd)$/gi, '').trim();
  let num = NaN;
  if (multiplier === 1 && /^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(cleaned)) {
    num = Number(cleaned.replace(/\./g, '').replace(',', '.'));
  } else if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(cleaned)) {
    num = Number(cleaned.replace(/,/g, ''));
  } else if (/^\d+(?:\.\d+)?$/.test(cleaned)) {
    num = Number(cleaned);
  } else if (/^\d+,\d+$/.test(cleaned)) {
    num = Number(cleaned.replace(',', '.'));
  }
  if (!Number.isFinite(num) || num <= 0) return '';
  const vnd = Math.round(num * multiplier);
  if (vnd <= 0 || vnd > 999999999) return '';
  return vnd.toLocaleString('vi-VN') + 'đ';
}

function parseStockNumber(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  // Handles "BD: 13.507", "BD: 0", "120", "0"
  const afterColon = text.includes(':') ? text.split(':').pop().trim() : text;
  const cleaned = afterColon.replace(/\./g, '').replace(/,/g, '').trim();
  if (!/^\d+$/.test(cleaned)) return null;
  return Number(cleaned);
}

function interpretStatus(statusText, stockRaw) {
  const k = stripAccents(statusText);
  const stockNum = parseStockNumber(stockRaw);
  if (/(ngung\s*ban|ngung\s*kinh\s*doanh|ngung|an\s*khoi|inactive|hidden|disabled|stop|bi\s*tu\s*choi)/.test(k)) {
    return {visible: false, availability: 'out_of_stock', label: 'Ngưng bán'};
  }
  if (/(tam\s*het\s*hang|het\s*hang|out[\s_-]*of[\s_-]*stock|sold[\s_-]*out)/.test(k)) {
    return {visible: true, availability: 'out_of_stock', label: 'Tạm hết hàng'};
  }
  if (stockNum === 0) {
    return {visible: true, availability: 'out_of_stock', label: 'Tạm hết hàng'};
  }
  if (/(dang\s*ban|co\s*gioi\s*han|con\s*hang|active|in[\s_-]*stock|selling|normal)/.test(k)) {
    return {visible: true, availability: 'in_stock', label: 'Đang bán'};
  }
  return {visible: true, availability: 'in_stock', label: 'Đang bán'};
}

export function normalizeImportRows(rows = [], mapping = {}, options = {}) {
  const {onlySouthRegion = true, priceMultiplier = 1, forceStatus = 'auto'} = options;
  const byId = new Map();
  let filteredOutRegion = 0;
  let skippedInvalid = 0;

  for (const row of rows) {
    const regionVal = mapping.region ? row[mapping.region] : '';
    if (onlySouthRegion && regionVal && !isSouthRegion(regionVal)) {
      filteredOutRegion++;
      continue;
    }
    let idVal = mapping.productId ? String(row[mapping.productId] ?? '').trim() : '';
    // Handles Thuocsi copied cell like "ID: 9726"
    const idMatch = idVal.match(/(?:ID\s*:\s*)?([A-Za-z0-9][A-Za-z0-9_-]{0,39})/i);
    idVal = idMatch ? idMatch[1] : '';
    if (!idVal && mapping.skuCode) {
      const sku = String(row[mapping.skuCode] ?? '').trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
      if (sku) idVal = sku;
    }
    const name = mapping.name ? String(row[mapping.name] ?? '').trim() : '';
    if (!idVal || !name) {
      skippedInvalid++;
      continue;
    }

    const statusInfo = forceStatus === 'auto'
      ? interpretStatus(mapping.status ? row[mapping.status] : '', mapping.stock ? row[mapping.stock] : '')
      : forceStatus === 'hidden'
        ? {visible: false, availability: 'out_of_stock', label: 'Ngưng bán'}
        : {visible: true, availability: forceStatus, label: forceStatus === 'out_of_stock' ? 'Tạm hết hàng' : 'Đang bán'};

    const sellPrice = mapping.price ? parseRawPrice(row[mapping.price], priceMultiplier) : '';
    const refPrice = mapping.refPrice ? parseRawPrice(row[mapping.refPrice], priceMultiplier) : '';

    byId.set(idVal, {
      productId: idVal,
      skuCode: mapping.skuCode ? String(row[mapping.skuCode] ?? '').trim() : '',
      name,
      brand: mapping.brand ? String(row[mapping.brand] ?? '').trim() : '',
      category: mapping.category ? String(row[mapping.category] ?? '').trim() : '',
      spec: mapping.spec ? String(row[mapping.spec] ?? '').trim() : '',
      sellPrice,
      refPrice,
      region: regionVal || 'MIENNAM',
      status: statusInfo.label,
      visible: statusInfo.visible,
      availability: statusInfo.availability,
      active: mapping.active ? String(row[mapping.active] ?? '').trim() : '',
      indication: mapping.indication ? String(row[mapping.indication] ?? '').trim() : '',
      image: mapping.image ? String(row[mapping.image] ?? '').trim() : '',
      regNumber: mapping.regNumber ? String(row[mapping.regNumber] ?? '').trim() : '',
      origin: mapping.origin ? String(row[mapping.origin] ?? '').trim() : '',
    });
  }

  return {
    items: [...byId.values()],
    filteredOutRegion,
    skippedInvalid,
  };
}

export function exportProductsToCsv(products = []) {
  const headers = ['product_id', 'product_name', 'brand', 'product_category', 'spec', 'price', 'nguon_gia', 'gia_drive_daily', 'ton_misa', 'ton_kho_da_nang', 'ton_kho_bd', 'tong_ton', 'quy_tac_ton_10', 'status', 'source', 'active', 'indication', 'image_url'];
  const escapeCell = value => {
    const str = String(value ?? '');
    if (/[",\r\n]/.test(str)) return '"' + str.replace(/"/g, '""') + '"';
    return str;
  };
  const lines = [headers.join(',')];
  for (const p of products) {
    const status = !p.visible ? 'Ngưng bán (Ẩn)' : p.availability === 'out_of_stock' ? 'Hết hàng (<10)' : 'Còn hàng';
    const misa = Number.isFinite(p.misaStock) ? p.misaStock : '';
    const daNang = Number.isFinite(p.daNangStock) ? p.daNangStock : '';
    const bd = Number.isFinite(p.bdStock) ? p.bdStock : '';
    const total = Number.isFinite(p.totalStock) ? p.totalStock : '';
    const ruleStatus = Number.isFinite(p.totalStock) ? (p.totalStock < 10 ? 'Hết hàng (<10)' : `Còn hàng (Đà Nẵng: ${daNang} | Bình Dương: ${bd})`) : '';
    const priceSourceLabel = p.priceSourceLabel || (p.priceMode === 'manual' ? 'Giá tự chỉnh' : 'Giá Drive Daily');
    const row = [
      p.productId, p.name, p.brand, p.category, p.spec,
      p.resolvedPrice || 'Liên hệ', priceSourceLabel, p.sheetPrice || '', misa, daNang, bd, total, ruleStatus, status, p.sourceLabel || '',
      p.active, p.indication, p.image,
    ];
    lines.push(row.map(escapeCell).join(','));
  }
  return '\uFEFF' + lines.join('\r\n');
}

// ============================================================
// NATIVE .XLSX WRITER & MISA AMIS KE TOAN + meInvoice EXPORTERS
// ============================================================
const encoder = new TextEncoder();
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function escapeXml(str = '') {
  return String(str ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colIndexToRef(idx) {
  let n = idx + 1;
  let ref = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    ref = String.fromCharCode(65 + rem) + ref;
    n = Math.floor((n - 1) / 26);
  }
  return ref;
}

function buildZipStore(files) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const nameBytes = encoder.encode(name);
    const dataBytes = content instanceof Uint8Array ? content : encoder.encode(String(content));
    const sum = crc32(dataBytes);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // Store (no compression)
    lv.setUint32(14, sum, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    localParts.push(local, dataBytes);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, sum, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);

    offset += local.length + dataBytes.length;
  }

  const cdLen = cdParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  const count = Object.keys(files).length;
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, count, true);
  ev.setUint16(10, count, true);
  ev.setUint32(12, cdLen, true);
  ev.setUint32(16, offset, true);

  const totalLen = offset + cdLen + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const part of [...localParts, ...cdParts, eocd]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

function buildSheetXml(headers, rows) {
  const allRows = [headers, ...rows];
  const widths = headers.map((h, colIdx) => {
    let maxLen = String(h ?? '').length;
    for (const r of rows) {
      const len = String(r[colIdx] ?? '').length;
      if (len > maxLen) maxLen = len;
    }
    return Math.min(48, Math.max(12, maxLen + 3));
  });
  const colsXml = `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`;
  const rowsXml = allRows.map((row, rIdx) => {
    const rNum = rIdx + 1;
    const isHead = rIdx === 0;
    const cellsXml = row.map((val, cIdx) => {
      const ref = `${colIndexToRef(cIdx)}${rNum}`;
      const styleAttr = isHead ? ' s="1"' : '';
      if (!isHead && typeof val === 'number' && Number.isFinite(val)) {
        return `<c r="${ref}"${styleAttr}><v>${val}</v></c>`;
      }
      const text = String(val ?? '');
      return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
    }).join('');
    return `<row r="${rNum}">${cellsXml}</row>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  ${colsXml}
  <sheetData>${rowsXml}</sheetData>
</worksheet>`;
}

export function buildXlsxBytes(sheets = []) {
  const safeSheets = (sheets.length ? sheets : [{name: 'Sheet1', headers: [], rows: []}]).map((s, idx) => ({
    name: String(s.name || `Sheet${idx + 1}`).replace(/[\\/*?:[\]]/g, '').slice(0, 31) || `Sheet${idx + 1}`,
    headers: Array.isArray(s.headers) ? s.headers : [],
    rows: Array.isArray(s.rows) ? s.rows : [],
  }));

  const files = {
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${safeSheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('\n  ')}
</Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${safeSheets.map((s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('\n    ')}
  </sheets>
</workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${safeSheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('\n  ')}
  <Relationship Id="rId${safeSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
    'xl/styles.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Arial"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Arial"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0B4F4A"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
  </cellXfs>
</styleSheet>`,
  };

  safeSheets.forEach((s, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = buildSheetXml(s.headers, s.rows);
  });

  return buildZipStore(files);
}

export function suggestMisaCustomerCode(customer) {
  const existing = String(customer?.admin?.misaCode || '').trim().toUpperCase();
  if (existing) return existing;
  const digits = String(customer?.phone || '').replace(/\D/g, '');
  if (digits.length >= 6) return 'KH' + digits.slice(-6);
  const idClean = String(customer?.id || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 6).toUpperCase();
  return 'KH' + (idClean || '000001');
}

function formatDateVn(iso) {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  const vn = new Date(d.getTime() + 7 * 3600000);
  const dd = String(vn.getUTCDate()).padStart(2, '0');
  const mm = String(vn.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = vn.getUTCFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

function inferUnitFromProduct(product, fallbackName = '') {
  const direct = String(product?.misaUnit || '').trim();
  if (direct) return direct;
  const src = `${product?.spec || ''} ${product?.name || fallbackName}`.toLowerCase();
  if (/\b(?:hộp|hop|h\/)\b|\(h\//i.test(src)) return 'Hộp';
  if (/\b(?:chai|lọ|lo|c\/)\b|\(c\//i.test(src)) return 'Chai';
  if (/\b(?:tuýp|tuyp|tube|t\/)\b|\(t\//i.test(src)) return 'Tuýp';
  if (/\b(?:vỉ|vi)\b|\(vỉ\//i.test(src)) return 'Vỉ';
  if (/\b(?:gói|goi)\b/i.test(src)) return 'Gói';
  if (/\b(?:ống|ong)\b/i.test(src)) return 'Ống';
  return 'Hộp';
}

const REVIEW_LABEL = {approved: 'Đã duyệt', pending: 'Chờ duyệt', needs_info: 'Cần bổ sung'};

export function buildMisaCustomerRows(customers = []) {
  const headers = [
    'Mã khách hàng (*)',
    'Tên khách hàng (*)',
    'Loại khách hàng',
    'Mã số thuế',
    'Địa chỉ',
    'Người mua hàng / Liên hệ',
    'Điện thoại',
    'Email nhận hóa đơn',
    'Nhóm khách hàng',
    'Số GPKD',
    'Số ĐĐKKDD',
    'Số GPP / GDP',
    'Địa chỉ giao hàng mặc định',
    'Trạng thái duyệt',
    'Ghi chú nội bộ',
  ];
  const rows = customers.map(c => {
    const p = c?.profile || {};
    const biz = p.business || {};
    const inv = p.invoice || {};
    const lic = biz.licenses || {};
    const shipList = Array.isArray(p.shippingAddresses) ? p.shippingAddresses : [];
    const defShip = shipList.find(a => a.isDefault) || shipList[0] || null;
    const shipAddr = defShip
      ? [defShip.address, defShip.ward, defShip.province].filter(Boolean).join(', ')
      : [p.address, p.ward, p.province].filter(Boolean).join(', ');
    const bizAddr = biz.address
      ? [biz.address, biz.ward, biz.province].filter(Boolean).join(', ')
      : '';
    const taxCode = String(inv.taxCode || biz.taxCode || '');
    const isOrg = Boolean(inv.companyName || biz.businessName || /^\d{10}(?:-\d{3})?$/.test(taxCode));
    return [
      suggestMisaCustomerCode(c),
      inv.companyName || biz.businessName || p.name || '',
      isOrg ? 'Tổ chức' : 'Cá nhân',
      taxCode,
      inv.companyAddress || bizAddr || shipAddr,
      inv.buyerFullName || biz.legalRep || p.name || '',
      String(c.phone || ''),
      inv.email || c.email || '',
      biz.entityType || '',
      lic.businessReg?.number || '',
      lic.pharmaEligibility?.number || '',
      lic.gpp?.number || '',
      shipAddr,
      REVIEW_LABEL[c?.admin?.reviewStatus] || 'Chờ duyệt',
      c?.admin?.reviewNote || '',
    ];
  });
  return {headers, rows};
}

export function exportCustomersToMisaXlsx(customers = []) {
  const {headers, rows} = buildMisaCustomerRows(customers);
  return buildXlsxBytes([{name: 'Khach_hang_MISA_AMIS', headers, rows}]);
}

export function exportCustomersToCsv(customers = []) {
  const {headers, rows} = buildMisaCustomerRows(customers);
  const escapeCell = value => {
    const str = String(value ?? '');
    if (/[",\r\n]/.test(str)) return '"' + str.replace(/"/g, '""') + '"';
    return str;
  };
  return '\uFEFF' + [headers, ...rows].map(r => r.map(escapeCell).join(',')).join('\r\n');
}

export function exportOrdersToMisaXlsx(orders = [], {
  customersById = new Map(),
  productsById = new Map(),
  vatMode = 'auto',
  warehouseCode = 'KHO_DN',
  paymentMethod = 'Chưa thu tiền',
} = {}) {
  const headers = [
    'Hình thức bán hàng',
    'Phương thức thanh toán',
    'Kiêm phiếu xuất kho',
    'Lập kèm hóa đơn',
    'Ngày hạch toán (*)',
    'Ngày chứng từ (*)',
    'Số chứng từ (*)',
    'Ngày hóa đơn',
    'Mã khách hàng',
    'Tên khách hàng',
    'Mã số thuế',
    'Địa chỉ',
    'Người mua hàng',
    'Email nhận hóa đơn',
    'Diễn giải',
    'Mã hàng (*)',
    'Tên hàng',
    'Kho',
    'ĐVT',
    'Số lượng',
    'Đơn giá',
    'Thành tiền',
    '% thuế GTGT',
    'Tiền thuế GTGT',
    'Tổng tiền thanh toán',
    'Địa chỉ giao hàng',
    'SĐT nhận hàng',
  ];

  const rows = [];
  for (const order of orders) {
    const acc = order.account || (order.accountId ? customersById.get(order.accountId) : null) || null;
    const p = acc?.profile || {};
    const biz = p.business || {};
    const inv = p.invoice || {};
    const shipList = Array.isArray(p.shippingAddresses) ? p.shippingAddresses : [];
    const defShip = shipList.find(a => a.isDefault) || shipList[0] || null;

    const dateStr = formatDateVn(order.createdAt);
    const shortId = String(order.requestId || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toUpperCase() || 'DONWEB';
    const voucherNo = `BH-${shortId}`;
    const misaCustCode = acc ? suggestMisaCustomerCode(acc) : '';
    const custName = inv.companyName || biz.businessName || order.customer?.name || p.name || '';
    const taxCode = String(inv.taxCode || biz.taxCode || '');
    const bizAddr = biz.address ? [biz.address, biz.ward, biz.province].filter(Boolean).join(', ') : '';
    const shipAddr = order.customer?.address
      || (defShip ? [defShip.address, defShip.ward, defShip.province].filter(Boolean).join(', ') : [p.address, p.ward, p.province].filter(Boolean).join(', '));
    const invoiceAddr = inv.companyAddress || bizAddr || shipAddr;
    const buyerName = inv.buyerFullName || biz.legalRep || order.customer?.name || p.name || '';
    const invoiceEmail = inv.email || acc?.email || '';
    const shipPhone = String(order.customer?.phone || defShip?.phone || acc?.phone || '');
    const description = `Bán hàng dược phẩm - ${custName || buyerName} (#${shortId})`;

    const items = Array.isArray(order.items) ? order.items : [];
    for (const it of items) {
      const prod = productsById.get(String(it.productId || '')) || null;
      const qty = Number(it.quantity) || 0;
      const unitPrice = Number.isFinite(it.price) ? Number(it.price) : 0;
      const amount = qty * unitPrice;
      const cat = String(prod?.category || '').toLowerCase();
      let vatRate = 5;
      if (vatMode === 'auto') {
        vatRate = (cat.includes('thuốc') || !cat) ? 5 : 8;
      } else if (vatMode === 'none') {
        vatRate = 0;
      } else {
        const parsed = Number(vatMode);
        vatRate = Number.isFinite(parsed) && parsed >= 0 ? parsed : 5;
      }
      const vatAmount = Math.round(amount * vatRate / 100);
      const grandTotal = amount + vatAmount;
      const itemCode = String(prod?.skuCode || prod?.misaCode || it.productId || '');
      const unit = inferUnitFromProduct(prod, it.name);

      rows.push([
        'Bán hàng hóa trong nước',
        paymentMethod,
        'Có',
        'Có',
        dateStr,
        dateStr,
        voucherNo,
        dateStr,
        misaCustCode,
        custName,
        taxCode,
        invoiceAddr,
        buyerName,
        invoiceEmail,
        description,
        itemCode,
        it.name || prod?.name || it.productId || '',
        warehouseCode,
        unit,
        qty,
        unitPrice,
        amount,
        vatMode === 'none' ? 'KCT' : vatRate,
        vatAmount,
        grandTotal,
        shipAddr,
        shipPhone,
      ]);
    }
  }

  return buildXlsxBytes([{name: 'Chung_tu_ban_hang_MISA', headers, rows}]);
}

export function exportAffiliateToXlsx({
  customers = [],
  monthlyRewards = [],
  referCode = '',
} = {}) {
  const customerHeaders = [
    'Tên khách hàng',
    'Loại hình',
    'Số điện thoại',
    'Tỉnh/Thành',
    'Mã giới thiệu',
    'Ngày đăng ký',
    'Đơn hoàn thành (6 tháng)',
    'GMV tính thưởng (VNĐ)',
    'Thưởng đơn đầu (VNĐ)',
    'Thưởng doanh thu (VNĐ)',
    'Tổng thưởng (VNĐ)',
    'Trạng thái',
  ];
  const customerRows = customers.map(c => [
    c.name || '',
    c.entityType || '',
    String(c.phone || ''),
    c.province || '',
    c.referCode || referCode || '',
    c.registeredAt ? formatDateVn(c.registeredAt) : '',
    Number(c.completedOrdersCount || 0),
    Number(c.gmv || 0),
    Number(c.firstOrderReward || 0),
    Number(c.revenueReward || 0),
    Number(c.totalReward || 0),
    c.statusLabel || '',
  ]);

  const monthHeaders = [
    'Tháng',
    'Khách tính thưởng',
    'Khách đăng ký mới',
    'Đơn đầu hoàn thành',
    'GMV (VNĐ)',
    'Thưởng đơn đầu (VNĐ)',
    'Thưởng doanh thu (VNĐ)',
    'Tổng thưởng (VNĐ)',
  ];
  const monthRows = monthlyRewards.map(m => [
    m.monthLabel || m.month || '',
    Number(m.customers || 0),
    Number(m.newCustomers || 0),
    Number(m.firstOrderCount || 0),
    Number(m.gmv || 0),
    Number(m.firstOrderReward || 0),
    Number(m.revenueReward || 0),
    Number(m.totalReward || 0),
  ]);

  return buildXlsxBytes([
    {name: 'Khach_hang_gioi_thieu', headers: customerHeaders, rows: customerRows},
    {name: 'Thuong_theo_thang', headers: monthHeaders, rows: monthRows},
  ]);
}
