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

export async function parseXlsx(buffer) {
  const zip = await readZipEntries(buffer);
  const sharedStrings = parseSharedStrings(await zip.readText('xl/sharedStrings.xml'));
  const sheetPath = zip.names.find(n => /^xl\/worksheets\/sheet1\.xml$/i.test(n))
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
