import {scrypt} from '@noble/hashes/scrypt.js';

const HOUR = 3600000;
const DAY = 24 * HOUR;
const SESSION_TTL = DAY;
const LOGIN_WINDOW = 15 * 60000;
const MAX_LOGIN_ATTEMPTS = 8;
const MAX_GLOBAL_LOGIN_ATTEMPTS = 25;
const MAX_PASSWORD_ATTEMPTS = 5;
const MAX_MISA_ITEMS = 5000;
const AUTH_MISA_CACHE_KEY = 'misa:authenticated';
const MAX_MEDIA_BYTES = 350 * 1024;
const MAX_BULK_ITEMS = 500;
const MISA_CACHE_TTL = 10 * 60000;
const MISA_STALE_TTL = 24 * HOUR;
const MISA_CHUNK_SIZE = 300;
const STATUS_CACHE_TTL = 5 * 60000;
const SCRYPT_OPTIONS = {N: 16384, r: 8, p: 5, dkLen: 32};
const misaMemoryCache = new Map();
const misaInFlight = new Map();
const sheetStatusMemoryCache = new Map();

const encoder = new TextEncoder();
const hex = bytes => [...bytes].map(n => n.toString(16).padStart(2, '0')).join('');
const randomHex = length => hex(crypto.getRandomValues(new Uint8Array(length)));
const sha256 = async value => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', typeof value === 'string' ? encoder.encode(value) : value)));
const json = (data, status = 200, extraHeaders = {}) => Response.json(data, {status, headers: {'Cache-Control': 'no-store', ...extraHeaders}});

export class SellerError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const cleanLine = (value, max = 300) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const cleanText = (value, max = 4000) => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);

function stripAccents(value = '') {
  return String(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
}

async function sameSecret(expected, actual) {
  if (typeof expected !== 'string' || typeof actual !== 'string' || !expected || !actual) return false;
  const a = await sha256(expected);
  const b = await sha256(actual);
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    throw new SellerError('Mật khẩu quản trị cần từ 8 đến 128 ký tự.');
  }
  const salt = randomHex(16);
  return {
    algorithm: 'scrypt-16384-8-5',
    salt,
    hash: hex(scrypt(encoder.encode(password), encoder.encode(salt), SCRYPT_OPTIONS)),
  };
}

function verifyPasswordHash(password, record) {
  if (typeof password !== 'string' || password.length > 128 || !record?.salt || !record?.hash) return false;
  const actual = hex(scrypt(encoder.encode(password), encoder.encode(record.salt), SCRYPT_OPTIONS));
  let diff = actual.length ^ record.hash.length;
  for (let i = 0; i < actual.length; i++) diff |= actual.charCodeAt(i) ^ (record.hash.charCodeAt(i) || 0);
  return diff === 0;
}

export function validateProductId(raw) {
  const id = cleanLine(raw, 40);
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(id)) {
    throw new SellerError('Mã sản phẩm chỉ gồm chữ, số, dấu gạch ngang/dưới (1–40 ký tự).');
  }
  return id;
}

export function formatPriceVnd(raw, allowEmpty = false) {
  if (raw === null || raw === undefined || raw === '') {
    if (allowEmpty) return '';
    return 'Liên hệ';
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0 || raw > 999999999) {
      throw new SellerError('Giá bán phải lớn hơn 0đ và không vượt quá 999.999.999đ.');
    }
    return Math.round(raw).toLocaleString('vi-VN') + 'đ';
  }
  const text = cleanLine(raw, 60);
  if (!text) return allowEmpty ? '' : 'Liên hệ';
  if (/^li[eê]n\s*h[eệ]$/i.test(text) || text === 'Liên hệ') return 'Liên hệ';
  const normalized = text.replace(/\s*(?:đ|₫|vnd)$/i, '').trim();
  let digits = '';
  if (/^\d+$/.test(normalized)) {
    digits = normalized;
  } else if (/^\d{1,3}(?:[.,\s]\d{3})+$/.test(normalized)) {
    digits = normalized.replace(/[.,\s]/g, '');
  } else {
    throw new SellerError(`Giá bán không hợp lệ: "${text}". Nhập số tiền VNĐ (vd: 185000) hoặc "Liên hệ".`);
  }
  const num = Number(digits);
  if (!Number.isSafeInteger(num) || num <= 0 || num > 999999999) {
    throw new SellerError('Giá bán phải lớn hơn 0đ và không vượt quá 999.999.999đ.');
  }
  return num.toLocaleString('vi-VN') + 'đ';
}

export function parseVndNumber(priceText) {
  if (typeof priceText !== 'string') return null;
  const trimmed = priceText.trim();
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)\s*(?:đ|₫|VND)$/i.test(trimmed)) return null;
  const n = Number(trimmed.replace(/\D/g, ''));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function sanitizeImageUrl(raw) {
  const value = cleanLine(raw, 600);
  if (!value) return '';
  if (/^images\/[A-Za-z0-9._/-]+$/.test(value) && !value.includes('..')) return value;
  if (/^\/media\/[a-f0-9]{24}\.(?:webp|jpg|png|gif|avif)$/.test(value)) return value;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      throw new Error('bad');
    }
    return parsed.href;
  } catch {
    throw new SellerError('Đường dẫn ảnh phải là HTTPS hợp lệ, ảnh đã tải lên hoặc ảnh trong kho website.');
  }
}

export function detectImageType(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12) {
    throw new SellerError('Dữ liệu ảnh không hợp lệ.');
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return {ext: 'jpg', mime: 'image/jpeg'};
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return {ext: 'png', mime: 'image/png'};
  }
  const head6 = String.fromCharCode(...bytes.subarray(0, 6));
  if (head6 === 'GIF87a' || head6 === 'GIF89a') return {ext: 'gif', mime: 'image/gif'};
  const riff = String.fromCharCode(...bytes.subarray(0, 4));
  const webp = String.fromCharCode(...bytes.subarray(8, 12));
  if (riff === 'RIFF' && webp === 'WEBP') return {ext: 'webp', mime: 'image/webp'};
  const ftyp = String.fromCharCode(...bytes.subarray(4, 8));
  if (ftyp === 'ftyp' && (webp === 'avif' || webp === 'avis')) return {ext: 'avif', mime: 'image/avif'};
  throw new SellerError('Chỉ hỗ trợ ảnh định dạng WebP, JPG, PNG, GIF hoặc AVIF.');
}

function decodeBase64Bytes(input) {
  if (typeof input !== 'string' || !input.trim()) throw new SellerError('Thiếu dữ liệu ảnh.');
  const stripped = input.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '').replace(/\s+/g, '');
  if (!stripped || stripped.length > Math.ceil(MAX_MEDIA_BYTES * 4 / 3) + 16) {
    throw new SellerError('Ảnh tải lên vượt quá giới hạn 350 KB. Vui lòng nén nhỏ hơn rồi thử lại.', 413);
  }
  let binary;
  try {
    binary = atob(stripped);
  } catch {
    throw new SellerError('Dữ liệu ảnh mã hóa base64 không hợp lệ.');
  }
  if (binary.length > MAX_MEDIA_BYTES) {
    throw new SellerError('Ảnh tải lên vượt quá giới hạn 350 KB.', 413);
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const VALID_AVAILABILITY = new Set(['in_stock', 'out_of_stock', 'unknown']);
const VALID_WAREHOUSE_STATE = new Set(['auto', 'in_stock', 'out_of_stock']);
const VALID_DEPT = /^[a-z0-9_-]{1,40}$/;
const VALID_BANNER_THEMES = new Set(['teal', 'navy', 'emerald', 'amber', 'rose']);
const VALID_BANNER_LINKS = new Set(['brand', 'category', 'url', 'zalo']);
const MAX_BANNERS = 12;
const DATA_SAN_SHEET_ID = '1TEOQde1O0JoikDJJnIbe6sdpGl3GL76kJf1hQ_MapCU';
const DATA_SAN_BACKUP_SHEET_ID = '1AlreWSLbHiXHGP9BqdMH1WC_wVyEbV3pRREXVuD3r9k';
const DATA_SAN_SHEET_URL = `https://docs.google.com/spreadsheets/d/${DATA_SAN_SHEET_ID}/edit`;
const DATA_SAN_BACKUP_URL = `https://docs.google.com/spreadsheets/d/${DATA_SAN_BACKUP_SHEET_ID}/edit`;

export function validateSheetWebhookUrl(raw) {
  const value = cleanLine(raw, 500);
  if (!value) return '';
  let parsed;
  try { parsed = new URL(value); } catch {
    throw new SellerError('URL Apps Script đồng bộ Data sàn không hợp lệ.');
  }
  const okHost = parsed.protocol === 'https:' && parsed.hostname === 'script.google.com' && !parsed.username && !parsed.password && !parsed.port;
  const okPath = /^\/(?:a\/macros\/[A-Za-z0-9.-]+\/)?macros\/s\/[A-Za-z0-9_-]{20,160}\/exec$/.test(parsed.pathname);
  if (!okHost || !okPath) {
    throw new SellerError('URL đồng bộ phải là Web App của Google Apps Script (dạng https://script.google.com/macros/s/.../exec).');
  }
  return parsed.origin + parsed.pathname;
}

export function validateWarehousesOverride(raw, existing = null) {
  if (raw === undefined) return existing || null;
  if (raw === null || raw === '') return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SellerError('Tùy chỉnh trạng thái 2 kho không hợp lệ.');
  }
  const dn = VALID_WAREHOUSE_STATE.has(raw.dn) ? raw.dn : (existing?.dn || 'auto');
  const bd = VALID_WAREHOUSE_STATE.has(raw.bd) ? raw.bd : (existing?.bd || 'auto');
  if (dn === 'auto' && bd === 'auto') return null;
  return {dn, bd};
}

function validateOptionalBdStock(raw, existing = null) {
  if (raw === undefined) return existing ?? null;
  if (raw === null || raw === '') return null;
  const num = Number(String(raw).replace(/[.,\s]/g, ''));
  if (!Number.isInteger(num) || num < 0 || num > 100000000) {
    throw new SellerError('Số tồn kho BD ghi lên Data sàn phải là số nguyên từ 0 trở lên.');
  }
  return num;
}

export function buildSheetSyncPayloadItem(productId, {
  item = null,
  base = null,
  sheetPrices = {},
  bdStocks = {},
  workerOrigin = '',
  storefrontOrigin = 'https://antinpharma.vn',
  overwriteExisting = true,
} = {}) {
  const id = String(productId);
  const name = item?.name || base?.name || '';
  const brand = item?.brand || base?.brand || '';
  const category = item?.category || base?.category || 'Khác';
  const spec = item?.spec || base?.spec || '';
  const active = item?.active || base?.active || '';
  const indication = item?.indication || base?.indication || '';
  const priceText = (item && (item.mode === 'custom' || item.priceMode === 'manual'))
    ? (item.price || 'Liên hệ')
    : (sheetPrices?.[id] || base?.price || 'Liên hệ');
  const priceVnd = parseVndNumber(priceText);
  const priceThousands = priceVnd ? Number((priceVnd / 1000).toFixed(3)) : '';
  // Stock ALWAYS follows Kho Bình Dương (BD) & Kho Đà Nẵng (MISA - BD), never manual override.
  const availability = base?.availability || item?.availability || 'in_stock';
  const bdStock = (bdStocks && Object.hasOwn(bdStocks, id) && Number.isInteger(bdStocks[id]) && bdStocks[id] >= 0)
    ? bdStocks[id]
    : 0;

  let imageUrl = item?.image || base?.image || '';
  if (imageUrl.startsWith('/media/') && workerOrigin) imageUrl = `${workerOrigin}${imageUrl}`;
  else if (imageUrl.startsWith('images/')) imageUrl = `${storefrontOrigin.replace(/\/+$/, '')}/${imageUrl}`;

  return {
    productId: id,
    region: 'MIENNAM',
    name,
    brand,
    category,
    spec,
    priceText,
    priceVnd: priceVnd || '',
    priceThousands,
    bdStock,
    availability,
    active,
    indication,
    imageUrl,
    modeLabel: item?.mode === 'custom' ? 'Tự thêm' : 'Ghi đè giá/TT',
    overwriteExisting: Boolean(overwriteExisting),
  };
}

function sanitizeHttpsLink(raw) {
  const value = cleanLine(raw, 500);
  if (!value) return '';
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('bad');
    return parsed.href;
  } catch {
    throw new SellerError('Đường dẫn đích quảng cáo phải bắt đầu bằng https:// hợp lệ.');
  }
}

const DEFAULT_BANNER_INTERVAL_SEC = 5;
const AFFILIATE_FIRST_ORDER_BONUS = 100000;
const AFFILIATE_REVENUE_RATE = 0.001;
const AFFILIATE_MONTHLY_REV_CAP = 20000000;
const AFFILIATE_WINDOW_MONTHS = 6;
const AFFILIATE_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const VALID_ORDER_FULFILLMENT = new Set(['pending', 'processing', 'completed', 'cancelled']);

function generateAffiliateCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let suffix = '';
  for (let i = 0; i < bytes.length; i++) {
    suffix += AFFILIATE_CODE_CHARS[bytes[i] % AFFILIATE_CODE_CHARS.length];
  }
  return 'AT' + suffix;
}

function getVnDateParts(input = Date.now()) {
  const ts = typeof input === 'number' ? input : Date.parse(String(input || ''));
  const safeTs = Number.isFinite(ts) ? ts : Date.now();
  const vn = new Date(safeTs + 7 * HOUR);
  return {
    year: vn.getUTCFullYear(),
    month: vn.getUTCMonth() + 1,
    day: vn.getUTCDate(),
    hour: vn.getUTCHours(),
    minute: vn.getUTCMinutes(),
  };
}

function getVnMonthKey(input = Date.now()) {
  const {year, month} = getVnDateParts(input);
  return `${year}-${String(month).padStart(2, '0')}`;
}

function formatMonthLabel(monthKey) {
  const m = String(monthKey || '').match(/^(\d{4})-(\d{2})$/);
  return m ? `${m[2]}/${m[1]}` : String(monthKey || '');
}

function addMonths(monthKey, delta) {
  const m = String(monthKey || '').match(/^(\d{4})-(\d{2})$/);
  if (!m) return monthKey;
  const total = Number(m[1]) * 12 + (Number(m[2]) - 1) + delta;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  return `${year}-${String(month).padStart(2, '0')}`;
}

function formatVnDateTime(input = Date.now()) {
  const {year, month, day, hour, minute} = getVnDateParts(input);
  const p = n => String(n).padStart(2, '0');
  return `${p(hour)}:${p(minute)} ${p(day)}/${p(month)}/${year}`;
}

function computeOrderNetGmv(order) {
  const items = Array.isArray(order?.items) ? order.items : [];
  let gross = 0;
  for (const it of items) {
    const qty = Number(it?.quantity);
    const price = Number(it?.price);
    if (Number.isFinite(qty) && qty > 0 && Number.isFinite(price) && price > 0) {
      gross += qty * price;
    }
  }
  const discount = Number.isFinite(Number(order?.discountVnd)) && Number(order.discountVnd) > 0
    ? Math.round(Number(order.discountVnd))
    : 0;
  return Math.max(0, Math.round(gross - discount));
}

export async function getOrCreateAffiliateConfig(storage, state = null) {
  const existing = await storage.get('seller:affiliate:config');
  if (existing?.referCode && /^[A-Z0-9_-]{4,32}$/.test(existing.referCode)) {
    return {
      referCode: existing.referCode,
      previousCodes: Array.isArray(existing.previousCodes) ? existing.previousCodes : [],
      active: existing.active !== false,
      firstOrderBonus: Number.isInteger(existing.firstOrderBonus) ? existing.firstOrderBonus : AFFILIATE_FIRST_ORDER_BONUS,
      revenueRate: Number.isFinite(existing.revenueRate) ? existing.revenueRate : AFFILIATE_REVENUE_RATE,
      monthlyRevenueCap: Number.isInteger(existing.monthlyRevenueCap) ? existing.monthlyRevenueCap : AFFILIATE_MONTHLY_REV_CAP,
      windowMonths: Number.isInteger(existing.windowMonths) ? existing.windowMonths : AFFILIATE_WINDOW_MONTHS,
      createdAt: existing.createdAt || new Date().toISOString(),
    };
  }
  const create = async () => {
    const again = await storage.get('seller:affiliate:config');
    if (again?.referCode && /^[A-Z0-9_-]{4,32}$/.test(again.referCode)) return again;
    const next = {
      referCode: generateAffiliateCode(),
      previousCodes: [],
      active: true,
      firstOrderBonus: AFFILIATE_FIRST_ORDER_BONUS,
      revenueRate: AFFILIATE_REVENUE_RATE,
      monthlyRevenueCap: AFFILIATE_MONTHLY_REV_CAP,
      windowMonths: AFFILIATE_WINDOW_MONTHS,
      createdAt: new Date().toISOString(),
    };
    await storage.put('seller:affiliate:config', next);
    return next;
  };
  return typeof state?.blockConcurrencyWhile === 'function'
    ? await state.blockConcurrencyWhile(create)
    : await create();
}

export function computeAffiliateReport({
  config,
  customers = [],
  orders = [],
  now = Date.now(),
  storefrontUrl = 'https://antinpharma.vn',
} = {}) {
  const referCode = String(config?.referCode || '').trim().toUpperCase();
  const firstOrderBonus = Number.isInteger(config?.firstOrderBonus) ? config.firstOrderBonus : AFFILIATE_FIRST_ORDER_BONUS;
  const revenueRate = Number.isFinite(config?.revenueRate) ? config.revenueRate : AFFILIATE_REVENUE_RATE;
  const monthlyRevenueCap = Number.isInteger(config?.monthlyRevenueCap) ? config.monthlyRevenueCap : AFFILIATE_MONTHLY_REV_CAP;
  const windowMonths = Number.isInteger(config?.windowMonths) && config.windowMonths > 0 ? config.windowMonths : AFFILIATE_WINDOW_MONTHS;

  const currentMonth = getVnMonthKey(now);
  const currentMonthLabel = formatMonthLabel(currentMonth);
  const utmTerm = currentMonth.replace('-', '');
  const baseUrl = String(storefrontUrl || 'https://antinpharma.vn').replace(/\/+$/, '');
  const referralLink = `${baseUrl}/?referCode=${encodeURIComponent(referCode)}&utm_source=seller_center&utm_medium=referral_link&utm_campaign=seller_affiliate&utm_term=${utmTerm}`;

  const allowedCodes = new Set(
    [referCode, ...(Array.isArray(config?.previousCodes) ? config.previousCodes : [])]
      .map(c => String(c || '').trim().toUpperCase())
      .filter(Boolean)
  );

  const completedByAccount = new Map();
  for (const ord of Array.isArray(orders) ? orders : []) {
    if (!ord || ord.fulfillmentStatus !== 'completed' || !ord.accountId) continue;
    if (!completedByAccount.has(ord.accountId)) completedByAccount.set(ord.accountId, []);
    completedByAccount.get(ord.accountId).push(ord);
  }
  for (const list of completedByAccount.values()) {
    list.sort((a, b) => String(a.completedAt || a.createdAt || '').localeCompare(String(b.completedAt || b.createdAt || '')));
  }

  const monthBuckets = new Map();
  const ensureBucket = monthKey => {
    let b = monthBuckets.get(monthKey);
    if (!b) {
      b = {
        month: monthKey,
        monthLabel: formatMonthLabel(monthKey),
        newCustomerCount: 0,
        firstOrderCount: 0,
        activeCustomerIds: new Set(),
        gmv: 0,
        firstOrderReward: 0,
        revenueReward: 0,
        totalReward: 0,
        customerGmv: new Map(),
      };
      monthBuckets.set(monthKey, b);
    }
    return b;
  };

  const referredRows = [];
  let newCustomersThisMonth = 0;

  for (const cust of Array.isArray(customers) ? customers : []) {
    const code = String(cust?.referral?.referCode || '').trim().toUpperCase();
    if (!code || !allowedCodes.has(code)) continue;

    const p = cust.profile || {};
    const biz = p.business || {};
    const inv = p.invoice || {};
    const ships = Array.isArray(p.shippingAddresses) ? p.shippingAddresses : [];
    const name = biz.businessName || inv.companyName || p.name || cust.phone || 'Khách hàng';
    const province = biz.province || p.province || ships[0]?.province || '';
    const registeredAt = cust.referral?.registeredAt || cust.createdAt || null;
    const regMonth = registeredAt ? getVnMonthKey(registeredAt) : '';
    if (regMonth === currentMonth) newCustomersThisMonth++;
    if (regMonth) {
      const regBucket = ensureBucket(regMonth);
      regBucket.newCustomerCount++;
    }

    const custOrders = completedByAccount.get(cust.id) || [];
    let firstCompletedAt = null;
    let firstCompletedMonth = '';
    let windowEndMonth = '';
    let totalGmv = 0;
    let completedOrdersCount = 0;
    let status = 'pending_first_order';
    let statusLabel = 'Chờ đơn đầu';
    const gmvByMonth = new Map();

    if (custOrders.length > 0) {
      firstCompletedAt = custOrders[0].completedAt || custOrders[0].createdAt || null;
      firstCompletedMonth = getVnMonthKey(firstCompletedAt);
      windowEndMonth = addMonths(firstCompletedMonth, windowMonths - 1);
      const firstBucket = ensureBucket(firstCompletedMonth);
      firstBucket.firstOrderCount++;
      firstBucket.activeCustomerIds.add(cust.id);

      for (const ord of custOrders) {
        const ordMonth = getVnMonthKey(ord.completedAt || ord.createdAt);
        if (ordMonth < firstCompletedMonth || ordMonth > windowEndMonth) continue;
        const gmv = computeOrderNetGmv(ord);
        completedOrdersCount++;
        totalGmv += gmv;
        const prevStat = gmvByMonth.get(ordMonth) || {orders: 0, gmv: 0};
        gmvByMonth.set(ordMonth, {orders: prevStat.orders + 1, gmv: prevStat.gmv + gmv});
        const mb = ensureBucket(ordMonth);
        mb.gmv += gmv;
        mb.activeCustomerIds.add(cust.id);
        mb.customerGmv.set(cust.id, (mb.customerGmv.get(cust.id) || 0) + gmv);
      }

      if (currentMonth > windowEndMonth) {
        status = 'expired';
        statusLabel = 'Hết hạn 6 tháng';
      } else {
        status = 'active';
        statusLabel = 'Đang tính thưởng';
      }
    }

    referredRows.push({
      id: cust.id,
      name,
      contactName: p.name || '',
      entityType: biz.entityType || '',
      phone: cust.phone || '',
      province,
      referCode: code,
      sourceSite: cust.sourceSite || 'antinpharma.vn',
      registeredAt,
      firstCompletedAt,
      firstCompletedMonth,
      windowEndMonth,
      completedOrdersCount,
      gmv: totalGmv,
      firstOrderReward: firstCompletedMonth ? firstOrderBonus : 0,
      revenueReward: 0,
      totalReward: firstCompletedMonth ? firstOrderBonus : 0,
      status,
      statusLabel,
      _gmvByMonth: gmvByMonth,
    });
  }

  for (const b of monthBuckets.values()) {
    b.firstOrderReward = b.firstOrderCount * firstOrderBonus;
    const rawRev = Math.round(b.gmv * revenueRate);
    b.revenueReward = Math.min(monthlyRevenueCap, rawRev);
    b.totalReward = b.firstOrderReward + b.revenueReward;

    // Allocate monthly revenue reward across customers with exact 1đ reconciliation (largest-remainder)
    b._customerRevShare = new Map();
    if (b.revenueReward > 0 && b.gmv > 0) {
      const shares = [];
      let floorSum = 0;
      for (const [custId, custGmv] of b.customerGmv.entries()) {
        if (custGmv <= 0) {
          b._customerRevShare.set(custId, 0);
          continue;
        }
        const exact = (custGmv / b.gmv) * b.revenueReward;
        const fl = Math.floor(exact);
        floorSum += fl;
        shares.push({custId, fl, frac: exact - fl, custGmv});
      }
      shares.sort((a, c) => (c.frac - a.frac) || (c.custGmv - a.custGmv) || a.custId.localeCompare(c.custId));
      let rem = b.revenueReward - floorSum;
      for (const s of shares) {
        const add = rem > 0 ? 1 : 0;
        if (rem > 0) rem--;
        b._customerRevShare.set(s.custId, s.fl + add);
      }
    }
  }

  for (const row of referredRows) {
    let revTotal = 0;
    const byMonth = {};
    if (row.firstCompletedMonth && !row._gmvByMonth.has(row.firstCompletedMonth)) {
      // Zero-GMV first completed order ("Liên hệ") still earns first-order bonus in that month
      byMonth[row.firstCompletedMonth] = {
        orders: 1,
        gmv: 0,
        firstOrderReward: row.firstOrderReward,
        revenueReward: 0,
        totalReward: row.firstOrderReward,
      };
    }
    for (const [mKey, stat] of row._gmvByMonth.entries()) {
      const b = monthBuckets.get(mKey);
      const mRev = b?._customerRevShare?.get(row.id) || 0;
      const mFirst = mKey === row.firstCompletedMonth ? row.firstOrderReward : 0;
      revTotal += mRev;
      byMonth[mKey] = {
        orders: stat.orders,
        gmv: stat.gmv,
        firstOrderReward: mFirst,
        revenueReward: mRev,
        totalReward: mFirst + mRev,
      };
    }
    row.revenueReward = revTotal;
    row.totalReward = row.firstOrderReward + revTotal;
    row.byMonth = byMonth;
    delete row._gmvByMonth;
  }

  referredRows.sort((a, b) => String(b.registeredAt || '').localeCompare(String(a.registeredAt || '')));

  const monthlyRewards = [...monthBuckets.values()]
    .filter(b => b.firstOrderCount > 0 || b.gmv > 0 || b.totalReward > 0)
    .sort((a, b) => b.month.localeCompare(a.month))
    .map(b => ({
      month: b.month,
      monthLabel: b.monthLabel,
      customers: b.activeCustomerIds.size || b.firstOrderCount,
      newCustomers: b.newCustomerCount,
      firstOrderCount: b.firstOrderCount,
      gmv: b.gmv,
      firstOrderReward: b.firstOrderReward,
      revenueReward: b.revenueReward,
      totalReward: b.totalReward,
    }));

  const curBucket = monthBuckets.get(currentMonth);
  const totalRewardAllTime = monthlyRewards.reduce((sum, m) => sum + m.totalReward, 0);

  return {
    config: {
      referCode,
      active: config?.active !== false,
      firstOrderBonus,
      revenueRate,
      monthlyRevenueCap,
      windowMonths,
    },
    referralLink,
    currentMonth,
    currentMonthLabel,
    utmTerm,
    updatedAt: new Date(now).toISOString(),
    updatedAtText: formatVnDateTime(now),
    kpis: {
      month: currentMonth,
      monthLabel: currentMonthLabel,
      newCustomersThisMonth,
      totalCustomers: referredRows.length,
      rewardThisMonth: curBucket?.totalReward || 0,
      firstOrderRewardThisMonth: curBucket?.firstOrderReward || 0,
      revenueRewardThisMonth: curBucket?.revenueReward || 0,
      gmvThisMonth: curBucket?.gmv || 0,
      totalRewardAllTime,
    },
    customers: referredRows,
    monthlyRewards,
  };
}

export function validateBannerIntervalSec(raw, fallback = DEFAULT_BANNER_INTERVAL_SEC) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n)) {
    throw new SellerError('Thời gian tự chuyển banner phải là số nguyên (giây).');
  }
  if (n === 0) return 0;
  if (n < 2 || n > 30) {
    throw new SellerError('Thời gian tự chuyển banner phải từ 2 đến 30 giây (hoặc 0 để tắt).');
  }
  return n;
}

export function validateBanners(rawList) {
  if (!Array.isArray(rawList)) throw new SellerError('Danh sách banner quảng cáo không hợp lệ.');
  if (rawList.length > MAX_BANNERS) {
    throw new SellerError(`Tối đa ${MAX_BANNERS} banner quảng cáo.`);
  }
  const seen = new Set();
  const out = [];
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new SellerError('Thông tin banner quảng cáo không hợp lệ.');
    }
    let id = cleanLine(raw.id, 50);
    if (!id || !/^[A-Za-z0-9_-]{1,50}$/.test(id) || seen.has(id)) {
      id = 'bn-' + randomHex(5);
    }
    seen.add(id);
    const active = raw.active !== false;
    const badge = cleanLine(raw.badge, 40);
    const brand = cleanLine(raw.brand, 100);
    const title = cleanLine(raw.title, 140);
    const subtitle = cleanLine(raw.subtitle, 240);
    const ctaText = cleanLine(raw.ctaText, 50) || 'Xem sản phẩm';
    const image = raw.image ? sanitizeImageUrl(raw.image) : '';
    if (!title && !image) {
      throw new SellerError('Mỗi banner cần có tiêu đề hoặc hình ảnh banner.');
    }
    const linkType = VALID_BANNER_LINKS.has(raw.linkType) ? raw.linkType : 'brand';
    const linkValue = linkType === 'url'
      ? sanitizeHttpsLink(raw.linkValue)
      : linkType === 'zalo'
        ? ''
        : cleanLine(raw.linkValue || brand, 140);
    if (linkType === 'url' && !linkValue) {
      throw new SellerError('Vui lòng nhập đường dẫn HTTPS cho banner.');
    }
    const theme = VALID_BANNER_THEMES.has(raw.theme) ? raw.theme : 'teal';
    out.push({id, active, badge, brand, title, subtitle, ctaText, linkType, linkValue, theme, image});
  }
  return out;
}

function toPublicBanner(banner, workerOrigin = '') {
  const resolveImg = url => url && url.startsWith('/media/') && workerOrigin ? `${workerOrigin}${url}` : url;
  return {
    id: banner.id,
    badge: banner.badge || '',
    brand: banner.brand || '',
    title: banner.title || '',
    subtitle: banner.subtitle || '',
    ctaText: banner.ctaText || 'Xem sản phẩm',
    linkType: banner.linkType || 'brand',
    linkValue: banner.linkValue || '',
    theme: banner.theme || 'teal',
    image: resolveImg(banner.image || ''),
  };
}

export function validateSellerItem(body, existing = null, {sheetPrice = ''} = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new SellerError('Thiếu thông tin sản phẩm.');
  }
  const productId = validateProductId(body.productId ?? existing?.productId);
  const mode = body.mode === 'custom' || (!body.mode && existing?.mode === 'custom') ? 'custom' : 'override';
  const visible = body.visible !== undefined ? Boolean(body.visible) : (existing?.visible ?? true);

  // Stock & 2-warehouse status ALWAYS follow Kho Bình Dương (BD) & Kho Đà Nẵng (MISA - BD).
  // Overrides on existing Sheet products NEVER override stock; custom products carry 2-warehouse computed status until next daily sync.
  const stockMode = 'auto';
  let availability = null;
  let warehouses = null;
  if (mode === 'custom') {
    const rawAvail = body.availability !== undefined ? body.availability : (existing?.availability ?? 'in_stock');
    if (rawAvail && !VALID_AVAILABILITY.has(rawAvail)) {
      throw new SellerError('Trạng thái tồn kho không hợp lệ.');
    }
    availability = rawAvail || 'in_stock';
    warehouses = validateWarehousesOverride(body.warehouses, existing?.warehouses || null);
  }

  let priceMode = body.priceMode === 'auto' || body.priceMode === 'manual'
    ? body.priceMode
    : (existing?.priceMode ?? (mode === 'custom' ? 'manual' : 'auto'));
  if (mode === 'custom') priceMode = 'manual';

  let price = '';
  if (priceMode === 'manual') {
    const rawPrice = body.price !== undefined ? body.price : existing?.price;
    price = formatPriceVnd(rawPrice, false);
  }

  const now = new Date().toISOString();
  const prevPriceMode = existing?.priceMode || 'auto';
  const prevPrice = existing?.price || '';
  const priceChanged = priceMode !== prevPriceMode || (priceMode === 'manual' && price !== prevPrice);
  const priceUpdatedAt = priceChanged ? now : (existing?.priceUpdatedAt || (priceMode === 'manual' ? (existing?.updatedAt || now) : null));
  const sheetPriceAtEdit = priceMode === 'manual'
    ? (priceChanged ? (cleanLine(sheetPrice, 40) || existing?.sheetPriceAtEdit || '') : (existing?.sheetPriceAtEdit || cleanLine(sheetPrice, 40)))
    : '';
  const priceSyncedAt = priceMode === 'manual'
    ? (priceChanged ? null : (existing?.priceSyncedAt || null))
    : null;

  const name = body.name !== undefined ? cleanLine(body.name, 220) : (existing?.name || '');
  if (mode === 'custom' && name.length < 2) {
    throw new SellerError('Sản phẩm mới cần có tên sản phẩm (tối thiểu 2 ký tự).');
  }
  const brand = body.brand !== undefined ? cleanLine(body.brand, 140) : (existing?.brand || '');
  const category = body.category !== undefined ? cleanLine(body.category, 80) : (existing?.category || (mode === 'custom' ? 'Khác' : ''));
  const spec = body.spec !== undefined ? cleanLine(body.spec, 140) : (existing?.spec || '');
  const active = body.active !== undefined ? cleanText(body.active, 2000) : (existing?.active || '');
  const indication = body.indication !== undefined ? cleanText(body.indication, 4000) : (existing?.indication || '');
  const image = body.image !== undefined ? sanitizeImageUrl(body.image) : (existing?.image || '');
  const imageThumb = body.imageThumb !== undefined ? sanitizeImageUrl(body.imageThumb) : (body.image !== undefined && body.image !== existing?.image ? '' : (existing?.imageThumb || ''));
  const imageRetina = body.imageRetina !== undefined ? sanitizeImageUrl(body.imageRetina) : (body.image !== undefined && body.image !== existing?.image ? '' : (existing?.imageRetina || ''));

  const groupRaw = body.group !== undefined ? cleanLine(body.group, 50) : (existing?.group || '');
  const group = groupRaw && VALID_DEPT.test(groupRaw) ? groupRaw : '';

  let departments = existing?.departments || [];
  if (body.departments !== undefined) {
    if (!Array.isArray(body.departments)) throw new SellerError('Danh sách chuyên khoa không hợp lệ.');
    departments = [...new Set(body.departments.map(d => cleanLine(d, 40)).filter(d => VALID_DEPT.test(d)))].slice(0, 15);
  }

  const regNumber = body.regNumber !== undefined ? cleanLine(body.regNumber, 80) : (existing?.regNumber || '');
  const origin = body.origin !== undefined ? cleanLine(body.origin, 80) : (existing?.origin || '');
  const skuCode = body.skuCode !== undefined ? cleanLine(body.skuCode, 80) : (existing?.skuCode || '');
  const note = body.note !== undefined ? cleanText(body.note, 1000) : (existing?.note || '');
  const sheetSync = existing?.sheetSync || null;

  return {
    productId,
    mode,
    visible,
    stockMode,
    availability,
    warehouses,
    bdStockOverride: null,
    priceMode,
    price,
    priceUpdatedAt,
    sheetPriceAtEdit,
    priceSyncedAt,
    name,
    brand,
    category,
    spec,
    active,
    indication,
    image,
    imageThumb,
    imageRetina,
    group,
    departments,
    regNumber,
    origin,
    skuCode,
    note,
    sheetSync,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
}

export function toPublicOverlayItem(item, workerOrigin = '') {
  const resolveImg = url => url && url.startsWith('/media/') && workerOrigin ? `${workerOrigin}${url}` : url;
  const out = {
    productId: item.productId,
    mode: item.mode,
    visible: item.visible !== false,
    stockMode: 'auto',
    updatedAt: item.updatedAt,
  };
  // Only brand-new custom products (not yet in base catalogue.js) carry 2-warehouse computed stock status.
  if (item.mode === 'custom') {
    if (item.availability) out.availability = item.availability;
    if (item.warehouses && typeof item.warehouses === 'object') {
      const wh = {};
      if (item.warehouses.dn === 'in_stock' || item.warehouses.dn === 'out_of_stock') wh.dn = item.warehouses.dn;
      if (item.warehouses.bd === 'in_stock' || item.warehouses.bd === 'out_of_stock') wh.bd = item.warehouses.bd;
      if (Object.keys(wh).length) out.warehouses = wh;
    }
  }
  if (item.name) out.name = item.name;
  if (item.brand) out.brand = item.brand;
  if (item.category) out.category = item.category;
  if (item.spec) out.spec = item.spec;
  if (item.active) out.active = item.active;
  if (item.indication) out.indication = item.indication;
  if (item.image) {
    out.image = resolveImg(item.image);
    if (item.imageThumb) out.imageThumb = resolveImg(item.imageThumb);
    if (item.imageRetina) out.imageRetina = resolveImg(item.imageRetina);
  }
  if (item.group) out.group = item.group;
  if (Array.isArray(item.departments) && item.departments.length) out.departments = item.departments;
  // NEVER include price, priceMode, priceUpdatedAt, sheetPriceAtEdit, note, sheetSync, or internal skuCode in public overlay.
  return out;
}

export function mergePricesWithSeller(sheetPrices, sellerItems, {customOnly = false} = {}) {
  const merged = {...(sheetPrices && typeof sheetPrices === 'object' ? sheetPrices : {})};
  const list = Array.isArray(sellerItems) ? sellerItems : Object.values(sellerItems || {});
  for (const item of list) {
    if (!item?.productId) continue;
    const id = String(item.productId);
    if (customOnly) {
      if (item.mode === 'custom' && !Object.hasOwn(merged, id)) {
        merged[id] = item.price || 'Liên hệ';
      }
      continue;
    }
    if (item.mode === 'custom' || item.priceMode === 'manual') {
      merged[id] = item.price || 'Liên hệ';
    }
  }
  return merged;
}

export function mergeCatalogueWithSeller(baseProducts, sellerItems, sheetPrices = null, {customPriceOnly = false} = {}) {
  const byId = new Map();
  const list = Array.isArray(sellerItems) ? sellerItems : Object.values(sellerItems || {});
  for (const item of list) {
    if (item?.productId) byId.set(String(item.productId), item);
  }
  const seen = new Set();
  const merged = (baseProducts || []).map(base => {
    const id = String(base.productId);
    seen.add(id);
    const over = byId.get(id);
    const next = {...base};
    if (over) {
      if (over.visible !== undefined) next.visible = over.visible !== false;
      // Stock availability & 2-warehouse status ALWAYS come from Kho Bình Dương (BD) & Kho Đà Nẵng (MISA - BD).
      for (const field of ['name', 'brand', 'category', 'spec', 'active', 'indication']) {
        if (over[field]) next[field] = over[field];
      }
      if (over.image) {
        if (over.image !== base.image) {
          next.image = over.image;
          next.imageThumb = over.imageThumb || '';
          next.imageRetina = over.imageRetina || '';
        } else {
          if (over.imageThumb) next.imageThumb = over.imageThumb;
          if (over.imageRetina) next.imageRetina = over.imageRetina;
        }
      }
      if (over.group) next.group = over.group;
      if (Array.isArray(over.departments) && over.departments.length) next.departments = over.departments;
    }
    if (over && (over.mode === 'custom' || (!customPriceOnly && over.priceMode === 'manual'))) {
      next.price = over.price || 'Liên hệ';
    } else if (sheetPrices !== null) {
      next.price = sheetPrices[id] ?? base.price ?? 'Liên hệ';
    }
    return next;
  });

  const customProducts = [];
  for (const item of list) {
    const id = String(item.productId);
    if (seen.has(id) || item.mode !== 'custom') continue;
    const entry = {
      productId: id,
      name: item.name || 'Đang cập nhật',
      brand: item.brand || '',
      category: item.category || 'Khác',
      spec: item.spec || '',
      active: item.active || '',
      indication: item.indication || '',
      image: item.image || '',
      imageThumb: item.imageThumb || '',
      imageRetina: item.imageRetina || '',
      visible: item.visible !== false,
      availability: item.availability || 'in_stock',
      price: item.price || 'Liên hệ',
    };
    if (item.group) entry.group = item.group;
    if (Array.isArray(item.departments) && item.departments.length) entry.departments = item.departments;
    customProducts.push(entry);
  }
  customProducts.sort((a, b) => {
    const tA = byId.get(a.productId)?.createdAt || '';
    const tB = byId.get(b.productId)?.createdAt || '';
    return tB.localeCompare(tA);
  });
  return [...customProducts, ...merged];
}

export async function listPrefix(storage, prefix) {
  const result = [];
  let startAfter;
  do {
    const batch = await storage.list({prefix, limit: 500, ...(startAfter ? {startAfter} : {})});
    for (const [key, value] of batch) result.push([key, value]);
    startAfter = batch.size === 500 ? result.at(-1)[0] : null;
  } while (startAfter);
  return result;
}

async function batchGet(storage, keys) {
  const result = new Map();
  for (let i = 0; i < keys.length; i += 128) {
    const chunk = keys.slice(i, i + 128);
    if (!chunk.length) continue;
    const res = await storage.get(chunk);
    if (res instanceof Map) {
      for (const [k, v] of res) result.set(k, v);
    } else {
      const values = await Promise.all(chunk.map(k => storage.get(k)));
      for (let j = 0; j < chunk.length; j++) {
        if (values[j] !== undefined) result.set(chunk[j], values[j]);
      }
    }
  }
  return result;
}

async function batchPut(storage, entries) {
  const useObjectBatch = typeof storage.transaction === 'function';
  for (let i = 0; i < entries.length; i += 128) {
    const chunk = entries.slice(i, i + 128);
    if (!chunk.length) continue;
    if (useObjectBatch) {
      await storage.put(Object.fromEntries(chunk));
    } else {
      await Promise.all(chunk.map(([k, v]) => storage.put(k, v)));
    }
  }
}

export async function getAllSellerItems(storage) {
  const entries = await listPrefix(storage, 'seller:item:');
  const map = {};
  for (const [, value] of entries) {
    if (value?.productId) map[String(value.productId)] = value;
  }
  return map;
}

async function bumpOverlayMeta(storage) {
  const prev = (await storage.get('seller:meta')) || {version: 0};
  const meta = {version: (prev.version || 0) + 1, updatedAt: new Date().toISOString()};
  await storage.put('seller:meta', meta);
  return meta;
}

async function getSheetSyncConfig(storage, env, {ensureSecret = false} = {}) {
  const stored = (await storage.get('seller:sheet-sync:config')) || {};
  const envUrl = cleanLine(env?.SHEET_SYNC_WEBHOOK_URL || '', 500);
  const envSecret = cleanLine(env?.SHEET_SYNC_WEBHOOK_SECRET || '', 128);
  let webhookUrl = stored.webhookUrl || envUrl || '';
  let webhookSecret = stored.webhookSecret || envSecret || '';
  if (!webhookSecret && ensureSecret) {
    webhookSecret = randomHex(24);
    await storage.put('seller:sheet-sync:config', {
      ...stored,
      webhookUrl,
      webhookSecret,
      autoSyncCustom: stored.autoSyncCustom !== false,
      updatedAt: new Date().toISOString(),
    });
  }
  return {
    webhookUrl,
    webhookSecret,
    autoSyncCustom: stored.autoSyncCustom !== false,
    updatedAt: stored.updatedAt || null,
    lastTestAt: stored.lastTestAt || null,
    lastTestOk: stored.lastTestOk ?? null,
    lastTestMessage: stored.lastTestMessage || '',
    source: stored.webhookUrl ? 'seller_center' : (envUrl ? 'worker_env' : 'none'),
  };
}

function publicSheetSyncStatus(cfg) {
  return {
    configured: Boolean(cfg.webhookUrl && cfg.webhookSecret),
    webhookUrl: cfg.webhookUrl || '',
    hasSecret: Boolean(cfg.webhookSecret),
    secretPreview: cfg.webhookSecret ? `${cfg.webhookSecret.slice(0, 6)}…${cfg.webhookSecret.slice(-4)}` : '',
    autoSyncCustom: cfg.autoSyncCustom !== false,
    updatedAt: cfg.updatedAt || null,
    lastTestAt: cfg.lastTestAt || null,
    lastTestOk: cfg.lastTestOk ?? null,
    lastTestMessage: cfg.lastTestMessage || '',
    dataSanSheetId: DATA_SAN_SHEET_ID,
    dataSanUrl: DATA_SAN_SHEET_URL,
    backupSheetId: DATA_SAN_BACKUP_SHEET_ID,
    backupUrl: DATA_SAN_BACKUP_URL,
  };
}

async function callSheetSyncWebhook(cfg, payload) {
  if (!cfg.webhookUrl || !cfg.webhookSecret) {
    throw new SellerError('Chưa cấu hình URL Apps Script ghi Data sàn trong mục Cài đặt & Đồng bộ.', 503);
  }
  const url = validateSheetWebhookUrl(cfg.webhookUrl);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {'Content-Type': 'text/plain;charset=utf-8'},
      body: JSON.stringify({
        secret: cfg.webhookSecret,
        dataSanSheetId: DATA_SAN_SHEET_ID,
        backupSheetId: DATA_SAN_BACKUP_SHEET_ID,
        ...payload,
      }),
      redirect: 'follow',
      signal: AbortSignal.timeout(25000),
    });
  } catch (err) {
    throw new SellerError(`Không kết nối được Google Apps Script ghi Data sàn (${err?.name || 'Lỗi mạng'}).`, 502);
  }
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch {
    if (/^\s*<!doctype html/i.test(text) || /<html/i.test(text)) {
      throw new SellerError('Apps Script trả về trang HTML (hãy kiểm tra quyền triển khai Web App: Thực thi dưới tên "Tôi" và Quyền truy cập "Bất kỳ ai").', 502);
    }
    throw new SellerError(`Apps Script trả về phản hồi không hợp lệ (HTTP ${res.status}).`, 502);
  }
  if (!res.ok || data?.ok !== true) {
    throw new SellerError(cleanLine(data?.error || `Google Sheet từ chối ghi dữ liệu (HTTP ${res.status}).`, 300), 502);
  }
  return data;
}

async function syncProductsToDriveSheet({
  productIds,
  storage,
  state,
  env,
  fetchCatalogue,
  workerOrigin = '',
  overwriteExisting = true,
  bdStockOverrides = null,
  throwIfUnconfigured = true,
}) {
  const cfg = await getSheetSyncConfig(storage, env);
  const now = new Date().toISOString();
  const ids = [...new Set(productIds.map(validateProductId))];
  if (!ids.length) return {ok: true, configured: Boolean(cfg.webhookUrl && cfg.webhookSecret), syncedCount: 0, results: [], items: []};

  if (!cfg.webhookUrl || !cfg.webhookSecret) {
    const pendingItems = [];
    await state.blockConcurrencyWhile(async () => {
      const existingMap = await batchGet(storage, ids.map(id => 'seller:item:' + id));
      const puts = [];
      for (const id of ids) {
        const existing = existingMap.get('seller:item:' + id);
        if (!existing) continue;
        const updated = {
          ...existing,
          sheetSync: {
            ...(existing.sheetSync || {}),
            status: 'pending',
            updatedAt: now,
            error: 'Chưa kết nối Apps Script ghi Data sàn trong Cài đặt & Đồng bộ.',
          },
        };
        puts.push(['seller:item:' + id, updated]);
        pendingItems.push(updated);
      }
      if (puts.length) await batchPut(storage, puts);
    });
    if (throwIfUnconfigured) {
      throw new SellerError('Chưa kết nối Google Apps Script để ghi thẳng vào Data sàn. Vào mục "Cài đặt & Đồng bộ" để dán URL Web App (1 phút).', 503);
    }
    return {
      ok: false,
      configured: false,
      status: 'pending',
      syncedCount: 0,
      pendingCount: pendingItems.length,
      items: pendingItems,
      message: 'Đã lưu lên website — đang chờ kết nối Apps Script trong Cài đặt & Đồng bộ để tự động ghi vào Data sàn.',
    };
  }

  const [priceRecord, stockRecord, itemsMap] = await Promise.all([
    storage.get('prices:current'),
    storage.get('stocks:current'),
    getAllSellerItems(storage),
  ]);
  let baseById = new Map();
  const needsBase = ids.some(id => {
    const it = itemsMap[id];
    return !it || it.mode !== 'custom' || !it.name;
  });
  if (needsBase && typeof fetchCatalogue === 'function' && env.CATALOGUE_URL) {
    try {
      const baseList = await fetchCatalogue(env.CATALOGUE_URL);
      baseById = new Map((baseList || []).map(p => [String(p.productId), p]));
    } catch {}
  }

  const payloadItems = [];
  for (const id of ids) {
    const item = itemsMap[id] || null;
    const base = baseById.get(id) || null;
    if (!item && !base) continue;
    const manualBd = bdStockOverrides && Object.hasOwn(bdStockOverrides, id)
      ? validateOptionalBdStock(bdStockOverrides[id], null)
      : null;
    const row = buildSheetSyncPayloadItem(id, {
      item,
      base,
      sheetPrices: priceRecord?.prices || {},
      bdStocks: stockRecord?.bdStocks || {},
      workerOrigin,
      overwriteExisting,
      bdStockOverride: manualBd,
    });
    if (!row.name) continue;
    payloadItems.push(row);
  }
  if (!payloadItems.length) {
    throw new SellerError('Không tìm thấy sản phẩm hợp lệ để đồng bộ lên Data sàn.');
  }

  let responseData;
  try {
    responseData = await callSheetSyncWebhook(cfg, {action: 'upsert', items: payloadItems});
  } catch (err) {
    const errMsg = err?.message || 'Lỗi đồng bộ Google Drive Data sàn.';
    const failedItems = [];
    await state.blockConcurrencyWhile(async () => {
      const existingMap = await batchGet(storage, payloadItems.map(r => 'seller:item:' + r.productId));
      const puts = [];
      for (const row of payloadItems) {
        const existing = existingMap.get('seller:item:' + row.productId);
        if (!existing) continue;
        const updated = {
          ...existing,
          sheetSync: {
            ...(existing.sheetSync || {}),
            status: 'error',
            updatedAt: now,
            error: cleanLine(errMsg, 260),
          },
        };
        puts.push(['seller:item:' + row.productId, updated]);
        failedItems.push(updated);
      }
      if (puts.length) await batchPut(storage, puts);
    });
    if (throwIfUnconfigured) throw err;
    return {
      ok: false,
      configured: true,
      status: 'error',
      syncedCount: 0,
      items: failedItems,
      error: errMsg,
      message: `Đã lưu lên website, nhưng chưa ghi được vào Data sàn: ${errMsg}`,
    };
  }

  const resById = new Map((Array.isArray(responseData.results) ? responseData.results : []).map(r => [String(r.productId), r]));
  const updatedItems = [];
  await state.blockConcurrencyWhile(async () => {
    const existingMap = await batchGet(storage, payloadItems.map(r => 'seller:item:' + r.productId));
    const puts = [];
    for (const row of payloadItems) {
      const receipt = resById.get(row.productId) || {};
      const existing = existingMap.get('seller:item:' + row.productId);
      if (existing) {
        const updated = {
          ...existing,
          ...(existing.priceMode === 'manual' ? {priceSyncedAt: now} : {}),
          sheetSync: {
            status: 'synced',
            syncedAt: now,
            updatedAt: now,
            dataSanTab: cleanLine(receipt.dataSanTab || 'TuThem_GhiDe', 40),
            dataSanAction: cleanLine(receipt.dataSanAction || 'updated', 24),
            dataSanRow: Number.isInteger(receipt.dataSanRow) ? receipt.dataSanRow : null,
            backupAction: cleanLine(receipt.backupAction || 'updated', 24),
            backupRow: Number.isInteger(receipt.backupRow) ? receipt.backupRow : null,
            error: '',
          },
        };
        puts.push(['seller:item:' + row.productId, updated]);
        updatedItems.push(updated);
      }
    }
    if (puts.length) await batchPut(storage, puts);
  });

  return {
    ok: true,
    configured: true,
    status: 'synced',
    syncedCount: payloadItems.length,
    syncedAt: now,
    results: Array.isArray(responseData.results) ? responseData.results : [],
    items: updatedItems,
  };
}

function validatePoolItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const idRaw = raw.productId ?? raw.id ?? '';
  const idStr = cleanLine(idRaw, 40);
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(idStr)) return null;
  const name = cleanLine(raw.name, 220);
  if (!name) return null;
  let sellPrice = '';
  if (raw.sellPrice !== undefined && raw.sellPrice !== null && raw.sellPrice !== '') {
    try { sellPrice = formatPriceVnd(raw.sellPrice, true); } catch { sellPrice = ''; }
  }
  let refPrice = '';
  if (raw.refPrice !== undefined && raw.refPrice !== null && raw.refPrice !== '') {
    try { refPrice = formatPriceVnd(raw.refPrice, true); } catch { refPrice = ''; }
  }
  let image = '';
  if (raw.image) {
    try { image = sanitizeImageUrl(raw.image); } catch { image = ''; }
  }
  return {
    productId: idStr,
    skuCode: cleanLine(raw.skuCode, 80),
    name,
    brand: cleanLine(raw.brand, 140),
    category: cleanLine(raw.category, 80),
    spec: cleanLine(raw.spec, 140),
    unit: cleanLine(raw.unit, 40),
    refPrice,
    sellPrice,
    region: cleanLine(raw.region, 40),
    status: cleanLine(raw.status, 40),
    active: cleanText(raw.active, 2000),
    indication: cleanText(raw.indication, 4000),
    image,
    regNumber: cleanLine(raw.regNumber, 80),
    origin: cleanLine(raw.origin, 80),
    updatedAt: new Date().toISOString(),
  };
}

export async function handlePublicOverlay(storage, workerOrigin = '') {
  const [meta, itemsMap, bannerRecord] = await Promise.all([
    storage.get('seller:meta'),
    getAllSellerItems(storage),
    storage.get('seller:banners'),
  ]);
  const items = {};
  for (const [id, item] of Object.entries(itemsMap)) {
    items[id] = toPublicOverlayItem(item, workerOrigin);
  }
  const banners = Array.isArray(bannerRecord?.banners)
    ? bannerRecord.banners.filter(b => b && b.active !== false).map(b => toPublicBanner(b, workerOrigin))
    : [];
  const bannersIntervalSec = Number.isInteger(bannerRecord?.intervalSec)
    ? bannerRecord.intervalSec
    : DEFAULT_BANNER_INTERVAL_SEC;
  const version = meta?.version || 0;
  const bannersUpdatedAt = bannerRecord?.updatedAt || null;
  const etag = `"ov-${version}-${bannersUpdatedAt || '0'}-${bannersIntervalSec}"`;
  return Response.json(
    {
      ok: true,
      version,
      updatedAt: meta?.updatedAt || null,
      items,
      banners,
      bannersIntervalSec,
      bannersUpdatedAt,
    },
    {status: 200, headers: {'Cache-Control': 'public, max-age=15, s-maxage=60, stale-while-revalidate=300', ETag: etag}}
  );
}

export async function handlePublicMedia(storage, mediaId) {
  if (!/^[a-f0-9]{24}\.(?:webp|jpg|png|gif|avif)$/.test(mediaId || '')) {
    return json({error: 'Ảnh không tồn tại.'}, 404);
  }
  const record = await storage.get('seller:media:' + mediaId);
  if (!record?.bytes || !record?.mime) return json({error: 'Ảnh không tồn tại.'}, 404);
  return new Response(record.bytes, {
    status: 200,
    headers: {
      'Content-Type': record.mime,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

async function checkSellerAuth(storage, authHeader) {
  if (!/^Bearer [a-f0-9]{64}$/.test(authHeader || '')) {
    throw new SellerError('Vui lòng đăng nhập Seller Center để tiếp tục.', 401);
  }
  const tokenHash = await sha256(authHeader.slice(7));
  const session = await storage.get('seller-session:' + tokenHash);
  if (!session || session.expiresAt <= Date.now()) {
    if (session) await storage.delete('seller-session:' + tokenHash);
    throw new SellerError('Phiên đăng nhập Seller Center đã hết hạn. Vui lòng đăng nhập lại.', 401);
  }
  return {session, tokenHash};
}

const DUMMY_SCRYPT_RECORD = {
  salt: '00000000000000000000000000000000',
  hash: '0'.repeat(64),
};

async function verifyAdminCredentials(storage, env, usernameInput, passwordInput) {
  const configuredUser = cleanLine(env.SELLER_ADMIN_USER || 'antinpharma', 80).toLowerCase();
  const inputUser = cleanLine(usernameInput, 80).toLowerCase();
  const userMatches = Boolean(inputUser && inputUser === configuredUser);

  const customAuth = await storage.get('seller:auth');
  if (customAuth?.passwordHash) {
    // Always execute scrypt even on unknown username to prevent timing-based user enumeration.
    const passOk = verifyPasswordHash(passwordInput, userMatches ? customAuth.passwordHash : DUMMY_SCRYPT_RECORD);
    return userMatches && passOk;
  }
  if (!env.SELLER_ADMIN_PASSWORD) {
    throw new SellerError('Seller Center chưa được cấu hình mật khẩu quản trị (SELLER_ADMIN_PASSWORD).', 503);
  }
  const passOk = await sameSecret(env.SELLER_ADMIN_PASSWORD, String(passwordInput || ''));
  return userMatches && passOk;
}

export async function handleSellerAction({path, body, authHeader, clientKey, storage, state, env, fetchCatalogue, getCatalogueEtag, workerOrigin = ''}) {
  if (path === '/seller/login') {
    const username = cleanLine(body?.username, 80);
    const password = typeof body?.password === 'string' ? body.password : '';
    if (!username || !password) throw new SellerError('Vui lòng nhập tài khoản và mật khẩu quản trị.');
    const rateKey = 'seller-rate:login:' + (clientKey || 'unknown');
    const globalRateKey = 'seller-rate:login-global';
    // Serialize login rate-limit check, verification, and failure increment inside blockConcurrencyWhile
    // to prevent parallel TOCTOU bursts from bypassing MAX_LOGIN_ATTEMPTS.
    // Catch SellerError inside the gate so failed logins never reset a real Durable Object.
    return await state.blockConcurrencyWhile(async () => {
      try {
        const now = Date.now();
        const [rate, globalRate] = await Promise.all([
          storage.get(rateKey),
          storage.get(globalRateKey),
        ]);
        const active = rate && now - rate.time < LOGIN_WINDOW ? rate : {time: now, count: 0};
        const globalActive = globalRate && now - globalRate.time < LOGIN_WINDOW ? globalRate : {time: now, count: 0};
        if (active.count >= MAX_LOGIN_ATTEMPTS || globalActive.count >= MAX_GLOBAL_LOGIN_ATTEMPTS) {
          throw new SellerError('Bạn đã nhập sai quá nhiều lần. Vui lòng chờ 15 phút rồi thử lại.', 429);
        }
        const valid = await verifyAdminCredentials(storage, env, username, password);
        if (!valid) {
          await Promise.all([
            storage.put(rateKey, {time: active.time, count: active.count + 1}),
            storage.put(globalRateKey, {time: globalActive.time, count: globalActive.count + 1}),
          ]);
          if (!await storage.getAlarm()) await storage.setAlarm(now + DAY);
          throw new SellerError('Tài khoản hoặc mật khẩu quản trị chưa đúng.', 401);
        }
        if (rate) await storage.delete(rateKey);
        const token = randomHex(32);
        const tokenHash = await sha256(token);
        const expiresAt = now + SESSION_TTL;
        const admin = {username: cleanLine(env.SELLER_ADMIN_USER || 'antinpharma', 80), name: 'An Tín Pharma'};
        await storage.put('seller-session:' + tokenHash, {admin, createdAt: now, expiresAt, time: now});
        if (!await storage.getAlarm()) await storage.setAlarm(now + DAY);
        return json({ok: true, token, expiresAt, admin});
      } catch (error) {
        return json({error: error instanceof SellerError ? error.message : 'Dịch vụ tạm thời chưa sẵn sàng.'}, error instanceof SellerError ? error.status : 503);
      }
    });
  }

  // Every other /seller/* route requires a valid admin session.
  const {session, tokenHash} = await checkSellerAuth(storage, authHeader);

  if (path === '/seller/me') {
    return json({ok: true, admin: session.admin, expiresAt: session.expiresAt});
  }

  if (path === '/seller/logout') {
    await storage.delete('seller-session:' + tokenHash);
    return json({ok: true});
  }

  if (path === '/seller/password') {
    const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';
    return await state.blockConcurrencyWhile(async () => {
      try {
        const now = Date.now();
        const pwdRateKey = 'seller-rate:password';
        const pwdRate = await storage.get(pwdRateKey);
        const active = pwdRate && now - pwdRate.time < LOGIN_WINDOW ? pwdRate : {time: now, count: 0};
        if (active.count >= MAX_PASSWORD_ATTEMPTS) {
          throw new SellerError('Bạn đã thử đổi mật khẩu quá nhiều lần. Vui lòng chờ 15 phút rồi thử lại.', 429);
        }
        const valid = await verifyAdminCredentials(storage, env, session.admin.username, currentPassword);
        if (!valid) {
          await storage.put(pwdRateKey, {time: active.time, count: active.count + 1});
          if (!await storage.getAlarm()) await storage.setAlarm(now + DAY);
          throw new SellerError('Mật khẩu hiện tại chưa đúng.', 403);
        }
        if (pwdRate) await storage.delete(pwdRateKey);
        const passwordHash = hashPassword(newPassword);
        await storage.put('seller:auth', {passwordHash, updatedAt: new Date().toISOString()});
        // Revoke all other sessions except the active one.
        const sessions = await listPrefix(storage, 'seller-session:');
        const others = sessions.map(([k]) => k).filter(k => k !== 'seller-session:' + tokenHash);
        if (others.length) await storage.delete(others);
        return json({ok: true});
      } catch (error) {
        return json({error: error instanceof SellerError ? error.message : 'Dịch vụ tạm thời chưa sẵn sàng.'}, error instanceof SellerError ? error.status : 503);
      }
    });
  }

  if (path === '/seller/bootstrap') {
    const misaCfg = getMisaConfig(env);
    const [priceRecord, stockRecord, thuocrePriceRecord, thuocreStockRecord, thuocreLotsMeta, itemsMap, draftEntries, storedPoolCount, meta, bannerRecord, sheetCfg, misaStockRecord, sheetSyncStatus] = await Promise.all([
      storage.get('prices:current'),
      storage.get('stocks:current'),
      storage.get('prices:thuocre'),
      storage.get('stocks:thuocre'),
      storage.get('lots:thuocre:meta'),
      getAllSellerItems(storage),
      listPrefix(storage, 'seller:draft:'),
      storage.get('seller:pool:count'),
      storage.get('seller:meta'),
      storage.get('seller:banners'),
      getSheetSyncConfig(storage, env),
      storage.get('seller:misa:stocks'),
      body?.includeStatus === true ? fetchSheetSyncStatus(env.CATALOGUE_URL) : null,
    ]);
    let poolCount = Number.isInteger(storedPoolCount) && storedPoolCount >= 0 ? storedPoolCount : null;
    if (poolCount === null) {
      poolCount = (await listPrefix(storage, 'seller:pool:')).length;
      await storage.put('seller:pool:count', poolCount).catch(() => {});
    }
    // Keep persistent MISA cache warm in the background only when a direct sheet ID is explicitly configured.
    if (misaCfg && typeof state?.waitUntil === 'function' && misaStockRecord?.cacheKey !== AUTH_MISA_CACHE_KEY) {
      const stockTs = misaStockRecord?.cacheKey === misaCfg.cacheKey ? Date.parse(misaStockRecord.fetchedAt || '') : 0;
      if (!Number.isFinite(stockTs) || Date.now() - stockTs >= MISA_CACHE_TTL) {
        state.waitUntil(fetchAndStoreMisa(storage, misaCfg).catch(() => {}));
      }
    }
    let baseProducts = null;
    let baseProductsUnchanged = false;
    let catalogueEtag = null;
    let catalogueError = null;
    if (body?.includeCatalogue !== false && typeof fetchCatalogue === 'function' && env.CATALOGUE_URL) {
      try {
        const fetched = await fetchCatalogue(env.CATALOGUE_URL, {
          allowTtl: true,
          forceRefresh: body?.refreshCatalogue === true,
        });
        if (Array.isArray(fetched)) {
          catalogueEtag = typeof getCatalogueEtag === 'function'
            ? await getCatalogueEtag(fetched)
            : (await sha256(JSON.stringify(fetched))).slice(0, 24);
          const clientEtag = cleanLine(body?.catalogueEtag, 64);
          if (clientEtag && clientEtag === catalogueEtag && body?.refreshCatalogue !== true) {
            baseProductsUnchanged = true;
            baseProducts = null;
          } else {
            baseProducts = fetched;
          }
        }
      } catch (err) {
        catalogueError = err?.message || 'Chưa tải được catalogue gốc.';
      }
    }
    const drafts = draftEntries.map(([, d]) => d).sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    const validMisaStock = misaStockRecord && (misaStockRecord.cacheKey === AUTH_MISA_CACHE_KEY || !misaCfg || misaStockRecord.cacheKey === misaCfg.cacheKey) ? misaStockRecord : null;
    return json({
      ok: true,
      admin: session.admin,
      overlayVersion: meta?.version || 0,
      overlayUpdatedAt: meta?.updatedAt || null,
      pricesUpdatedAt: priceRecord?.updatedAt || null,
      sheetPrices: priceRecord?.prices || {},
      thuocrePrices: thuocrePriceRecord?.prices || {},
      thuocrePricesUpdatedAt: thuocrePriceRecord?.updatedAt || null,
      thuocreDnStocks: thuocreStockRecord?.dnStocks || {},
      thuocreLotsMeta: thuocreLotsMeta || null,
      bdStocks: stockRecord?.bdStocks || {},
      bdStocksUpdatedAt: stockRecord?.updatedAt || null,
      minTotalStock: 10,
      misaStocks: validMisaStock?.stocks || null,
      misaSummary: validMisaStock ? {
        updatedAt: validMisaStock.updatedAt || '',
        fetchedAt: validMisaStock.fetchedAt || null,
        total: validMisaStock.total || 0,
        inStockCount: validMisaStock.inStockCount || 0,
        warehouses: Array.isArray(validMisaStock.warehouses) ? validMisaStock.warehouses : [],
      } : null,
      sheetSyncStatus: sheetSyncStatus || null,
      sheetSync: publicSheetSyncStatus(sheetCfg),
      overrides: itemsMap,
      drafts,
      poolCount,
      banners: Array.isArray(bannerRecord?.banners) ? bannerRecord.banners : [],
      bannersIntervalSec: Number.isInteger(bannerRecord?.intervalSec) ? bannerRecord.intervalSec : DEFAULT_BANNER_INTERVAL_SEC,
      bannersUpdatedAt: bannerRecord?.updatedAt || null,
      baseProducts,
      baseProductsUnchanged,
      catalogueEtag,
      catalogueError,
    });
  }

  if (path === '/seller/sheet-sync/config') {
    const action = cleanLine(body?.action || 'get', 30);
    if (action === 'get') {
      const cfg = await getSheetSyncConfig(storage, env, {ensureSecret: true});
      return json({ok: true, config: publicSheetSyncStatus(cfg), webhookSecret: cfg.webhookSecret});
    }
    if (action === 'generate_secret') {
      const prev = await getSheetSyncConfig(storage, env);
      const nextSecret = randomHex(24);
      const updatedAt = new Date().toISOString();
      const next = {
        webhookUrl: prev.webhookUrl,
        webhookSecret: nextSecret,
        autoSyncCustom: prev.autoSyncCustom !== false,
        updatedAt,
        lastTestAt: null,
        lastTestOk: null,
        lastTestMessage: '',
      };
      await storage.put('seller:sheet-sync:config', next);
      return json({ok: true, config: publicSheetSyncStatus(next), webhookSecret: nextSecret});
    }
    if (action === 'save') {
      const prev = await getSheetSyncConfig(storage, env, {ensureSecret: true});
      const webhookUrl = body?.webhookUrl !== undefined ? validateSheetWebhookUrl(body.webhookUrl) : prev.webhookUrl;
      let webhookSecret = body?.webhookSecret !== undefined ? cleanLine(body.webhookSecret, 128) : prev.webhookSecret;
      if (!webhookSecret) webhookSecret = prev.webhookSecret || randomHex(24);
      if (webhookSecret.length < 16) throw new SellerError('Mã bảo mật đồng bộ Data sàn cần tối thiểu 16 ký tự.');
      const autoSyncCustom = body?.autoSyncCustom !== undefined ? Boolean(body.autoSyncCustom) : prev.autoSyncCustom;
      const updatedAt = new Date().toISOString();
      const next = {
        webhookUrl,
        webhookSecret,
        autoSyncCustom,
        updatedAt,
        lastTestAt: prev.lastTestAt,
        lastTestOk: prev.lastTestOk,
        lastTestMessage: prev.lastTestMessage,
      };
      let testResult = null;
      if (body?.test === true && webhookUrl) {
        try {
          const ping = await callSheetSyncWebhook(next, {action: 'ping'});
          next.lastTestAt = new Date().toISOString();
          next.lastTestOk = true;
          next.lastTestMessage = cleanLine(ping.message || `Kết nối thành công (${ping.dataSanRows ?? '?'} dòng Data sàn · ${ping.backupRows ?? '?'} dòng Backup 1)`, 240);
          testResult = ping;
        } catch (err) {
          next.lastTestAt = new Date().toISOString();
          next.lastTestOk = false;
          next.lastTestMessage = cleanLine(err.message || 'Kiểm tra kết nối thất bại.', 240);
          await storage.put('seller:sheet-sync:config', next);
          throw err;
        }
      }
      await storage.put('seller:sheet-sync:config', next);
      return json({ok: true, config: publicSheetSyncStatus(next), webhookSecret, testResult});
    }
    if (action === 'test') {
      const cfg = await getSheetSyncConfig(storage, env);
      try {
        const ping = await callSheetSyncWebhook(cfg, {action: 'ping'});
        const next = {
          ...cfg,
          lastTestAt: new Date().toISOString(),
          lastTestOk: true,
          lastTestMessage: cleanLine(ping.message || `Kết nối thành công (${ping.dataSanRows ?? '?'} dòng Data sàn · ${ping.backupRows ?? '?'} dòng Backup 1)`, 240),
        };
        await storage.put('seller:sheet-sync:config', next);
        return json({ok: true, config: publicSheetSyncStatus(next), testResult: ping});
      } catch (err) {
        const next = {
          ...cfg,
          lastTestAt: new Date().toISOString(),
          lastTestOk: false,
          lastTestMessage: cleanLine(err.message || 'Kiểm tra kết nối thất bại.', 240),
        };
        await storage.put('seller:sheet-sync:config', next);
        throw err;
      }
    }
    throw new SellerError('Hành động cấu hình Data sàn không hợp lệ.');
  }

  if (path === '/seller/sheet-sync/push') {
    let ids = [];
    if (body?.allCustom === true) {
      const itemsMap = await getAllSellerItems(storage);
      ids = Object.values(itemsMap)
        .filter(it => it?.mode === 'custom' && (body?.forceAll === true || it.sheetSync?.status !== 'synced'))
        .map(it => it.productId);
      if (!ids.length) {
        return json({ok: true, syncedCount: 0, results: [], items: [], message: 'Tất cả sản phẩm tự thêm đều đã được đồng bộ lên Data sàn.'});
      }
    } else {
      ids = Array.isArray(body?.productIds) ? body.productIds : (body?.productId ? [body.productId] : []);
      if (!ids.length || ids.length > MAX_BULK_ITEMS) {
        throw new SellerError(`Cần chọn từ 1 đến ${MAX_BULK_ITEMS} sản phẩm để đẩy lên Data sàn.`);
      }
    }
    const syncRes = await syncProductsToDriveSheet({
      productIds: ids,
      storage,
      state,
      env,
      fetchCatalogue,
      workerOrigin,
      overwriteExisting: body?.overwriteExisting !== false,
      bdStockOverrides: body?.bdStockOverrides && typeof body.bdStockOverrides === 'object' ? body.bdStockOverrides : null,
      throwIfUnconfigured: true,
    });
    const meta = (await storage.get('seller:meta')) || {version: 0, updatedAt: null};
    return json({
      ...syncRes,
      overlayVersion: meta.version,
      overlayUpdatedAt: meta.updatedAt,
    });
  }

  if (path === '/seller/banners/save') {
    const banners = validateBanners(body?.banners ?? []);
    const updatedAt = new Date().toISOString();
    const {intervalSec, meta} = await state.blockConcurrencyWhile(async () => {
      const existing = await storage.get('seller:banners');
      const fallbackSec = Number.isInteger(existing?.intervalSec) ? existing.intervalSec : DEFAULT_BANNER_INTERVAL_SEC;
      const nextSec = validateBannerIntervalSec(body?.intervalSec, fallbackSec);
      await storage.put('seller:banners', {version: 1, updatedAt, intervalSec: nextSec, banners});
      const nextMeta = await bumpOverlayMeta(storage);
      return {intervalSec: nextSec, meta: nextMeta};
    });
    return json({
      ok: true,
      banners,
      bannersIntervalSec: intervalSec,
      bannersUpdatedAt: updatedAt,
      overlayVersion: meta.version,
      overlayUpdatedAt: meta.updatedAt,
    });
  }

  if (path === '/seller/product/save') {
    const productId = validateProductId(body?.productId);
    const result = await state.blockConcurrencyWhile(async () => {
      const [existing, priceRecord] = await Promise.all([
        storage.get('seller:item:' + productId),
        storage.get('prices:current'),
      ]);
      const sheetPrice = priceRecord?.prices?.[productId] || '';
      const item = validateSellerItem(body, existing, {sheetPrice});
      await storage.put('seller:item:' + item.productId, item);
      if (body?.draftId && /^[A-Za-z0-9_-]{1,64}$/.test(String(body.draftId))) {
        await storage.delete('seller:draft:' + body.draftId);
      }
      const meta = await bumpOverlayMeta(storage);
      return {item, meta};
    });
    const cfg = await getSheetSyncConfig(storage, env);
    const shouldSyncSheet = body?.syncToSheet === true || (result.item.mode === 'custom' && body?.syncToSheet !== false && cfg.autoSyncCustom !== false);
    let sheetSyncResult = null;
    let finalItem = result.item;
    if (shouldSyncSheet) {
      sheetSyncResult = await syncProductsToDriveSheet({
        productIds: [result.item.productId],
        storage,
        state,
        env,
        fetchCatalogue,
        workerOrigin,
        overwriteExisting: body?.overwriteSheet !== false,
        throwIfUnconfigured: false,
      });
      if (sheetSyncResult?.items?.[0]) finalItem = sheetSyncResult.items[0];
    }
    return json({
      ok: true,
      item: finalItem,
      sheetSyncResult,
      overlayVersion: result.meta.version,
      overlayUpdatedAt: result.meta.updatedAt,
    });
  }

  if (path === '/seller/product/reset') {
    const productId = validateProductId(body?.productId);
    const meta = await state.blockConcurrencyWhile(async () => {
      await storage.delete('seller:item:' + productId);
      return bumpOverlayMeta(storage);
    });
    return json({ok: true, productId, overlayVersion: meta.version, overlayUpdatedAt: meta.updatedAt});
  }

  if (path === '/seller/product/bulk') {
    const action = cleanLine(body?.action, 40);
    if (action === 'upsert_batch') {
      const rawItems = Array.isArray(body?.items) ? body.items : [];
      if (!rawItems.length || rawItems.length > MAX_BULK_ITEMS) {
        throw new SellerError(`Mỗi lượt cập nhật hàng loạt cần từ 1 đến ${MAX_BULK_ITEMS} sản phẩm.`);
      }
      const result = await state.blockConcurrencyWhile(async () => {
        const idsInBatch = rawItems.map(raw => validateProductId(raw?.productId));
        const [priceRecord, existingMap] = await Promise.all([
          storage.get('prices:current'),
          batchGet(storage, [...new Set(idsInBatch)].map(id => 'seller:item:' + id)),
        ]);
        const sheetPrices = priceRecord?.prices || {};
        const saved = [];
        const puts = [];
        for (let i = 0; i < rawItems.length; i++) {
          const raw = rawItems[i];
          const id = idsInBatch[i];
          const key = 'seller:item:' + id;
          const existing = existingMap.get(key) || null;
          const item = validateSellerItem(raw, existing, {sheetPrice: sheetPrices[id] || ''});
          existingMap.set(key, item);
          puts.push([key, item]);
          saved.push(item);
        }
        await batchPut(storage, puts);
        const meta = await bumpOverlayMeta(storage);
        return {saved, meta};
      });
      const cfg = await getSheetSyncConfig(storage, env);
      const idsToSync = body?.syncToSheet === true
        ? result.saved.map(it => it.productId)
        : (body?.syncToSheet !== false && cfg.autoSyncCustom !== false)
          ? result.saved.filter(it => it.mode === 'custom').map(it => it.productId)
          : [];
      let sheetSyncResult = null;
      let finalItems = result.saved;
      if (idsToSync.length) {
        sheetSyncResult = await syncProductsToDriveSheet({
          productIds: idsToSync,
          storage,
          state,
          env,
          fetchCatalogue,
          workerOrigin,
          overwriteExisting: body?.overwriteSheet !== false,
          throwIfUnconfigured: false,
        });
        if (Array.isArray(sheetSyncResult?.items) && sheetSyncResult.items.length) {
          const updatedMap = new Map(sheetSyncResult.items.map(it => [it.productId, it]));
          finalItems = result.saved.map(it => updatedMap.get(it.productId) || it);
        }
      }
      return json({
        ok: true,
        count: finalItems.length,
        items: finalItems,
        sheetSyncResult,
        overlayVersion: result.meta.version,
        overlayUpdatedAt: result.meta.updatedAt,
      });
    }

    const ids = Array.isArray(body?.productIds) ? [...new Set(body.productIds.map(validateProductId))] : [];
    if (!ids.length || ids.length > MAX_BULK_ITEMS) {
      throw new SellerError(`Chọn từ 1 đến ${MAX_BULK_ITEMS} sản phẩm để thao tác hàng loạt.`);
    }

    if (action === 'reset_override') {
      const meta = await state.blockConcurrencyWhile(async () => {
        await storage.delete(ids.map(id => 'seller:item:' + id));
        return bumpOverlayMeta(storage);
      });
      return json({ok: true, count: ids.length, overlayVersion: meta.version, overlayUpdatedAt: meta.updatedAt});
    }

    if (action === 'use_drive_price') {
      const result = await state.blockConcurrencyWhile(async () => {
        const existingMap = await batchGet(storage, ids.map(id => 'seller:item:' + id));
        const saved = [];
        const puts = [];
        for (const id of ids) {
          const key = 'seller:item:' + id;
          const existing = existingMap.get(key);
          if (!existing || existing.mode === 'custom') continue;
          const item = validateSellerItem({productId: id, mode: 'override', priceMode: 'auto', price: ''}, existing);
          puts.push([key, item]);
          saved.push(item);
        }
        if (puts.length) await batchPut(storage, puts);
        const meta = saved.length ? await bumpOverlayMeta(storage) : ((await storage.get('seller:meta')) || {version: 0, updatedAt: null});
        return {saved, meta};
      });
      return json({ok: true, count: result.saved.length, items: result.saved, overlayVersion: result.meta.version, overlayUpdatedAt: result.meta.updatedAt});
    }

    if (action === 'set_status') {
      const status = cleanLine(body?.status, 30);
      if (!['hidden', 'visible'].includes(status)) {
        throw new SellerError('Tồn kho luôn được tính tự động theo Kho Bình Dương và Kho Đà Nẵng; chỉ hỗ trợ bật hoặc ẩn hiển thị sản phẩm.');
      }
      const result = await state.blockConcurrencyWhile(async () => {
        const existingMap = await batchGet(storage, ids.map(id => 'seller:item:' + id));
        const saved = [];
        const puts = [];
        for (const id of ids) {
          const key = 'seller:item:' + id;
          const existing = existingMap.get(key) || null;
          const patch = {productId: id, mode: existing?.mode || 'override', visible: status !== 'hidden'};
          const item = validateSellerItem(patch, existing);
          puts.push([key, item]);
          saved.push(item);
        }
        if (puts.length) await batchPut(storage, puts);
        const meta = await bumpOverlayMeta(storage);
        return {saved, meta};
      });
      return json({ok: true, count: result.saved.length, items: result.saved, overlayVersion: result.meta.version, overlayUpdatedAt: result.meta.updatedAt});
    }

    if (action === 'set_price') {
      const formatted = formatPriceVnd(body?.price, false);
      const result = await state.blockConcurrencyWhile(async () => {
        const [priceRecord, existingMap] = await Promise.all([
          storage.get('prices:current'),
          batchGet(storage, ids.map(id => 'seller:item:' + id)),
        ]);
        const sheetPrices = priceRecord?.prices || {};
        const saved = [];
        const puts = [];
        for (const id of ids) {
          const key = 'seller:item:' + id;
          const existing = existingMap.get(key) || null;
          const item = validateSellerItem(
            {productId: id, mode: existing?.mode || 'override', priceMode: 'manual', price: formatted},
            existing,
            {sheetPrice: sheetPrices[id] || ''}
          );
          puts.push([key, item]);
          saved.push(item);
        }
        if (puts.length) await batchPut(storage, puts);
        const meta = await bumpOverlayMeta(storage);
        return {saved, meta};
      });
      return json({ok: true, count: result.saved.length, items: result.saved, overlayVersion: result.meta.version, overlayUpdatedAt: result.meta.updatedAt});
    }

    if (action === 'adjust_price') {
      const percent = Number(body?.percent);
      if (!Number.isFinite(percent) || percent < -90 || percent > 500 || percent === 0) {
        throw new SellerError('Tỷ lệ điều chỉnh giá cần nằm trong khoảng -90% đến +500% (khác 0).');
      }
      const roundStep = [1, 100, 500, 1000].includes(Number(body?.roundStep)) ? Number(body.roundStep) : 100;
      const result = await state.blockConcurrencyWhile(async () => {
        const [priceRecord, existingMap] = await Promise.all([
          storage.get('prices:current'),
          batchGet(storage, ids.map(id => 'seller:item:' + id)),
        ]);
        const sheetPrices = priceRecord?.prices || {};
        const saved = [];
        const puts = [];
        let skipped = 0;
        for (const id of ids) {
          const key = 'seller:item:' + id;
          const existing = existingMap.get(key) || null;
          const currentText = existing && (existing.mode === 'custom' || existing.priceMode === 'manual')
            ? existing.price : sheetPrices[id];
          const currentNum = parseVndNumber(currentText);
          if (!currentNum) { skipped++; continue; }
          const nextNum = Math.max(roundStep, Math.round((currentNum * (1 + percent / 100)) / roundStep) * roundStep);
          const item = validateSellerItem({
            productId: id,
            mode: existing?.mode || 'override',
            priceMode: 'manual',
            price: nextNum,
          }, existing, {sheetPrice: sheetPrices[id] || ''});
          puts.push([key, item]);
          saved.push(item);
        }
        if (puts.length) await batchPut(storage, puts);
        const meta = saved.length ? await bumpOverlayMeta(storage) : ((await storage.get('seller:meta')) || {version: 0, updatedAt: null});
        return {saved, skipped, meta};
      });
      return json({ok: true, count: result.saved.length, skipped: result.skipped, items: result.saved, overlayVersion: result.meta.version, overlayUpdatedAt: result.meta.updatedAt});
    }

    throw new SellerError('Hành động hàng loạt không được hỗ trợ.');
  }

  if (path === '/seller/draft/save') {
    const draftId = cleanLine(body?.draftId || ('draft-' + randomHex(6)), 64);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(draftId)) throw new SellerError('Mã bản nháp không hợp lệ.');
    const draft = {
      draftId,
      productId: cleanLine(body?.productId, 40),
      mode: body?.mode === 'override' ? 'override' : 'custom',
      name: cleanLine(body?.name, 220),
      brand: cleanLine(body?.brand, 140),
      category: cleanLine(body?.category, 80),
      spec: cleanLine(body?.spec, 140),
      price: cleanLine(body?.price, 60),
      priceMode: body?.priceMode === 'auto' ? 'auto' : 'manual',
      stockMode: body?.stockMode === 'auto' ? 'auto' : 'manual',
      availability: VALID_AVAILABILITY.has(body?.availability) ? body.availability : 'in_stock',
      visible: body?.visible !== false,
      active: cleanText(body?.active, 2000),
      indication: cleanText(body?.indication, 4000),
      image: cleanLine(body?.image, 600),
      group: cleanLine(body?.group, 50),
      departments: Array.isArray(body?.departments) ? body.departments.map(d => cleanLine(d, 40)).filter(Boolean).slice(0, 15) : [],
      regNumber: cleanLine(body?.regNumber, 80),
      origin: cleanLine(body?.origin, 80),
      skuCode: cleanLine(body?.skuCode, 80),
      note: cleanText(body?.note, 1000),
      updatedAt: new Date().toISOString(),
    };
    await storage.put('seller:draft:' + draftId, draft);
    return json({ok: true, draft});
  }

  if (path === '/seller/draft/delete') {
    const draftId = cleanLine(body?.draftId, 64);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(draftId)) throw new SellerError('Mã bản nháp không hợp lệ.');
    await storage.delete('seller:draft:' + draftId);
    return json({ok: true, draftId});
  }

  if (path === '/seller/media/upload') {
    const bytes = decodeBase64Bytes(body?.dataBase64);
    const {ext, mime} = detectImageType(bytes);
    const mediaHash = await sha256(bytes);
    const mediaId = `${mediaHash.slice(0, 24)}.${ext}`;
    await storage.put('seller:media:' + mediaId, {mime, bytes, size: bytes.length, createdAt: new Date().toISOString()});
    const mediaPath = `/media/${mediaId}`;
    const url = workerOrigin ? `${workerOrigin}${mediaPath}` : mediaPath;
    return json({ok: true, mediaId, path: mediaPath, url, mime, size: bytes.length});
  }

  if (path === '/seller/pool/import') {
    const rawItems = Array.isArray(body?.items) ? body.items : [];
    const replace = body?.replace === true;
    if (!replace && (!rawItems.length || rawItems.length > MAX_BULK_ITEMS)) {
      throw new SellerError(`Mỗi lượt nhập kho tham khảo cần từ 1 đến ${MAX_BULK_ITEMS} dòng.`);
    }
    if (rawItems.length > MAX_BULK_ITEMS) {
      throw new SellerError(`Tối đa ${MAX_BULK_ITEMS} sản phẩm mỗi lượt nhập.`);
    }
    const result = await state.blockConcurrencyWhile(async () => {
      if (replace) {
        const existingKeys = (await listPrefix(storage, 'seller:pool:')).map(([k]) => k).filter(k => k !== 'seller:pool:count');
        for (let i = 0; i < existingKeys.length; i += 128) {
          await storage.delete(existingKeys.slice(i, i + 128));
        }
      }
      let imported = 0;
      let skipped = 0;
      const puts = [];
      for (const raw of rawItems) {
        const valid = validatePoolItem(raw);
        if (!valid) { skipped++; continue; }
        puts.push(['seller:pool:' + valid.productId, valid]);
        imported++;
      }
      if (puts.length) await batchPut(storage, puts);
      const total = replace
        ? new Set(puts.map(([k]) => k)).size
        : (await listPrefix(storage, 'seller:pool:')).filter(([k]) => k !== 'seller:pool:count').length;
      await storage.put('seller:pool:count', total);
      return {imported, skipped, total};
    });
    return json({ok: true, ...result});
  }

  if (path === '/seller/pool/search') {
    const query = stripAccents(cleanLine(body?.q, 120));
    const page = Math.max(1, Number.parseInt(body?.page, 10) || 1);
    const pageSize = Math.min(50, Math.max(5, Number.parseInt(body?.pageSize, 10) || 10));
    const entries = (await listPrefix(storage, 'seller:pool:')).filter(([k]) => k !== 'seller:pool:count');
    const matched = [];
    for (const [, item] of entries) {
      if (!item || typeof item !== 'object') continue;
      if (!query) {
        matched.push(item);
        continue;
      }
      const hay = stripAccents([item.productId, item.skuCode, item.name, item.brand, item.active, item.spec, item.category].join(' '));
      if (hay.includes(query)) matched.push(item);
    }
    const start = (page - 1) * pageSize;
    return json({
      ok: true,
      total: matched.length,
      poolTotal: entries.length,
      page,
      pageSize,
      items: matched.slice(start, start + pageSize),
    });
  }

  if (path === '/seller/pool/clear') {
    const deleted = await state.blockConcurrencyWhile(async () => {
      const keys = (await listPrefix(storage, 'seller:pool:')).map(([k]) => k).filter(k => k !== 'seller:pool:count');
      for (let i = 0; i < keys.length; i += 128) {
        await storage.delete(keys.slice(i, i + 128));
      }
      await storage.put('seller:pool:count', 0);
      return keys.length;
    });
    return json({ok: true, deleted});
  }

  if (path === '/seller/customers' || path === '/seller/customer/review' || path === '/seller/customer/doc') {
    if (!env?.ACCOUNTS) {
      throw new SellerError('Dịch vụ dữ liệu khách hàng chưa sẵn sàng.', 503);
    }
    const accounts = env.ACCOUNTS.get(env.ACCOUNTS.idFromName('customer-accounts'));
    const internalPath = path === '/seller/customers'
      ? '/internal/admin/customers/list'
      : path === '/seller/customer/review'
        ? '/internal/admin/customers/review'
        : '/internal/admin/customers/doc';
    const res = await accounts.fetch(new Request('https://internal' + internalPath, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-Client-Key': clientKey || 'seller-admin'},
      body: JSON.stringify(body || {}),
    }));
    const data = await res.json().catch(() => ({}));
    return json(data, res.status);
  }

  if (path === '/seller/orders') {
    const limit = Math.min(200, Math.max(1, Number.parseInt(body?.limit, 10) || 100));
    const entries = await listPrefix(storage, 'history:');
    let customerById = new Map();
    if (env?.ACCOUNTS) {
      try {
        const accounts = env.ACCOUNTS.get(env.ACCOUNTS.idFromName('customer-accounts'));
        const cRes = await accounts.fetch(new Request('https://internal/internal/admin/customers/list', {
          method: 'POST',
          headers: {'Content-Type': 'application/json', 'X-Client-Key': clientKey || 'seller-admin'},
          body: JSON.stringify({limit: 2000}),
        }));
        if (cRes.ok) {
          const cData = await cRes.json();
          if (Array.isArray(cData?.customers)) {
            customerById = new Map(cData.customers.map(c => [c.id, c]));
          }
        }
      } catch {}
    }
    const orders = entries
      .map(([key, record]) => {
        const accountId = decodeURIComponent(key.split(':')[1] || '');
        const matched = accountId ? customerById.get(accountId) : null;
        return {accountId, ...record, ...(matched ? {account: matched} : {})};
      })
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
      .slice(0, limit);
    return json({ok: true, total: entries.length, orders});
  }

  if (path === '/seller/order/status') {
    const requestId = cleanLine(body?.requestId, 80);
    if (!requestId) throw new SellerError('Thiếu mã đơn hàng cần cập nhật.');
    const fulfillmentStatus = cleanLine(body?.fulfillmentStatus, 30);
    if (!VALID_ORDER_FULFILLMENT.has(fulfillmentStatus)) {
      throw new SellerError('Trạng thái xử lý đơn hàng không hợp lệ.');
    }
    let discountVnd;
    if (body?.discountVnd !== undefined && body?.discountVnd !== null && body?.discountVnd !== '') {
      const n = Number(body.discountVnd);
      if (!Number.isFinite(n) || n < 0 || n > 1e12) {
        throw new SellerError('Giá trị giảm trừ khuyến mãi không hợp lệ.');
      }
      discountVnd = Math.round(n);
    }
    const accountIdHint = cleanLine(body?.accountId, 80);
    const updated = await state.blockConcurrencyWhile(async () => {
      const prefix = accountIdHint ? `history:${encodeURIComponent(accountIdHint)}:` : 'history:';
      const entries = await listPrefix(storage, prefix);
      let found = entries.find(([, rec]) => rec?.requestId === requestId);
      if (!found && accountIdHint) {
        const allEntries = await listPrefix(storage, 'history:');
        found = allEntries.find(([, rec]) => rec?.requestId === requestId);
      }
      if (!found) throw new SellerError('Không tìm thấy đơn hàng.', 404);
      const [key, record] = found;
      const nowIso = new Date().toISOString();
      const next = {
        ...record,
        fulfillmentStatus,
        fulfillmentUpdatedAt: nowIso,
      };
      if (fulfillmentStatus === 'completed') {
        next.completedAt = record.completedAt || nowIso;
      } else {
        delete next.completedAt;
      }
      if (discountVnd !== undefined) {
        next.discountVnd = discountVnd;
      }
      await storage.put(key, next);
      const resolvedAccountId = decodeURIComponent(key.split(':')[1] || '');
      return {accountId: resolvedAccountId, ...next};
    });
    return json({ok: true, order: updated});
  }

  if (path === '/seller/affiliate') {
    const config = await getOrCreateAffiliateConfig(storage, state);
    const [orderEntries, customers] = await Promise.all([
      listPrefix(storage, 'history:'),
      (async () => {
        if (!env?.ACCOUNTS) return [];
        try {
          const accounts = env.ACCOUNTS.get(env.ACCOUNTS.idFromName('customer-accounts'));
          const cRes = await accounts.fetch(new Request('https://internal/internal/admin/customers/list', {
            method: 'POST',
            headers: {'Content-Type': 'application/json', 'X-Client-Key': clientKey || 'seller-admin'},
            body: JSON.stringify({limit: 2000}),
          }));
          if (!cRes.ok) return [];
          const cData = await cRes.json().catch(() => ({}));
          return Array.isArray(cData?.customers) ? cData.customers : [];
        } catch {
          return [];
        }
      })(),
    ]);
    const orders = orderEntries.map(([key, record]) => {
      const accountId = decodeURIComponent(key.split(':')[1] || '');
      return {accountId, ...record};
    });
    let storefrontUrl = 'https://antinpharma.vn';
    if (env?.CATALOGUE_URL) {
      try {
        const parsed = new URL(env.CATALOGUE_URL);
        if (parsed.protocol === 'https:') storefrontUrl = parsed.origin;
      } catch {}
    }
    const report = computeAffiliateReport({config, customers, orders, storefrontUrl});
    return json({ok: true, ...report});
  }

  if (path === '/seller/misa') {
    const misaCfg = getMisaConfig(env);
    const forceRefresh = body?.refresh === true;
    // Prefer authenticated MISA snapshot stored via POST /admin/misa (private Google Sheet sync).
    const authCached = misaMemoryCache.get(AUTH_MISA_CACHE_KEY) || await readMisaFromStorage(storage, AUTH_MISA_CACHE_KEY);
    if (authCached) misaMemoryCache.set(AUTH_MISA_CACHE_KEY, authCached);
    if (!misaCfg) {
      if (authCached) {
        return json({...authCached.data, cached: true, authenticatedSync: true});
      }
      throw new SellerError('Dữ liệu kho MISA chưa được đồng bộ có xác thực. Hãy chạy đồng bộ giá/kho hoặc kiểm tra cấu hình đồng bộ MISA.', 503);
    }
    const {cacheKey} = misaCfg;
    if (!forceRefresh) {
      let cached = misaMemoryCache.get(cacheKey);
      if (!cached) {
        const stored = await readMisaFromStorage(storage, cacheKey);
        if (stored) {
          cached = stored;
          misaMemoryCache.set(cacheKey, stored);
        }
      }
      if (cached) {
        const age = Date.now() - cached.ts;
        if (age < MISA_CACHE_TTL) {
          return json({...cached.data, cached: true});
        }
        if (age < MISA_STALE_TTL) {
          if (typeof state?.waitUntil === 'function') {
            state.waitUntil(fetchAndStoreMisa(storage, misaCfg).catch(() => {}));
          }
          return json({...cached.data, cached: true, stale: true});
        }
      }
    }
    try {
      const payload = await fetchAndStoreMisa(storage, misaCfg);
      return json({...payload, cached: false});
    } catch (err) {
      if (authCached) return json({...authCached.data, cached: true, authenticatedSync: true});
      throw err;
    }
  }

  throw new SellerError('Không tìm thấy chức năng Seller Center.', 404);
}

function getMisaConfig(env) {
  const sheetId = cleanLine(env?.MISA_SHEET_ID || '', 80);
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(sheetId)) return null;
  const summaryGid = cleanLine(env?.MISA_SUMMARY_GID || '1348180310', 20);
  const detailGid = cleanLine(env?.MISA_DETAIL_GID || '838681155', 20);
  return {sheetId, summaryGid, detailGid, cacheKey: `${sheetId}:${summaryGid}:${detailGid}`};
}

async function fetchSheetSyncStatus(catalogueUrl) {
  if (!catalogueUrl) return null;
  let statusUrl;
  try {
    statusUrl = new URL('/data/catalogue-status.json', catalogueUrl).toString();
  } catch {
    return null;
  }
  const cached = sheetStatusMemoryCache.get(statusUrl);
  if (cached && Date.now() - cached.ts < STATUS_CACHE_TTL) return cached.data;
  try {
    const res = await fetch(statusUrl, {signal: AbortSignal.timeout(2500)});
    if (!res.ok) return cached?.data || null;
    const data = await res.json();
    if (data && typeof data === 'object') {
      sheetStatusMemoryCache.set(statusUrl, {ts: Date.now(), data});
      return data;
    }
  } catch {}
  return cached?.data || null;
}

async function readMisaFromStorage(storage, cacheKey) {
  const meta = await storage.get('seller:misa:meta');
  if (!meta || meta.cacheKey !== cacheKey || !Number.isInteger(meta.chunkCount) || meta.chunkCount < 0) return null;
  const ts = Date.parse(meta.fetchedAt || '');
  if (!Number.isFinite(ts)) return null;
  const chunkPromises = [];
  for (let i = 0; i < meta.chunkCount; i++) {
    chunkPromises.push(storage.get(`seller:misa:chunk:${i}`));
  }
  const chunks = await Promise.all(chunkPromises);
  const items = [];
  for (const ch of chunks) {
    if (!Array.isArray(ch)) return null;
    for (const item of ch) items.push(item);
  }
  return {
    ts,
    data: {
      ok: true,
      updatedAt: meta.updatedAt || '',
      warehouses: Array.isArray(meta.warehouses) ? meta.warehouses : [],
      total: items.length,
      inStockCount: meta.inStockCount || 0,
      items,
      fetchedAt: meta.fetchedAt,
    },
  };
}

async function writeMisaToStorage(storage, cacheKey, payload) {
  const items = Array.isArray(payload.items) ? payload.items : [];
  const stocks = {};
  for (const it of items) {
    if (it?.code) stocks[String(it.code)] = Math.max(0, Math.round(Number(it.stock) || 0));
  }
  const prevMeta = await storage.get('seller:misa:meta');
  const prevChunks = Number.isInteger(prevMeta?.chunkCount) ? prevMeta.chunkCount : 0;
  const chunkCount = Math.ceil(items.length / MISA_CHUNK_SIZE);
  const puts = [
    storage.put('seller:misa:stocks', {
      cacheKey,
      updatedAt: payload.updatedAt || '',
      fetchedAt: payload.fetchedAt,
      total: items.length,
      inStockCount: payload.inStockCount || 0,
      warehouses: Array.isArray(payload.warehouses) ? payload.warehouses : [],
      stocks,
    }),
    storage.put('seller:misa:meta', {
      cacheKey,
      updatedAt: payload.updatedAt || '',
      fetchedAt: payload.fetchedAt,
      total: items.length,
      inStockCount: payload.inStockCount || 0,
      warehouses: Array.isArray(payload.warehouses) ? payload.warehouses : [],
      chunkCount,
    }),
  ];
  for (let i = 0; i < chunkCount; i++) {
    puts.push(storage.put(`seller:misa:chunk:${i}`, items.slice(i * MISA_CHUNK_SIZE, (i + 1) * MISA_CHUNK_SIZE)));
  }
  await Promise.all(puts);
  if (prevChunks > chunkCount) {
    const staleKeys = [];
    for (let i = chunkCount; i < prevChunks; i++) staleKeys.push(`seller:misa:chunk:${i}`);
    await storage.delete(staleKeys);
  }
}

async function fetchAndStoreMisa(storage, {sheetId, summaryGid, detailGid, cacheKey}) {
  const existing = misaInFlight.get(cacheKey);
  if (existing) return existing;
  const run = (async () => {
    const fetchCsv = async gid => {
      const url = `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&gid=${encodeURIComponent(gid)}`;
      const res = await fetch(url, {redirect: 'follow', signal: AbortSignal.timeout(15000)});
      if (!res.ok) throw new SellerError(`Chưa tải được dữ liệu kho MISA từ Google Sheet (HTTP ${res.status}).`, 502);
      const text = await res.text();
      if (/^\s*<!doctype html/i.test(text) || /^\s*<html/i.test(text)) {
        throw new SellerError('Bảng kho MISA chưa cấp quyền đọc CSV. Vui lòng kiểm tra quyền chia sẻ Google Sheet MISA.', 502);
      }
      return text;
    };
    const [summaryCsv, detailCsv] = await Promise.all([
      fetchCsv(summaryGid),
      fetchCsv(detailGid).catch(() => ''),
    ]);
    const parsed = parseMisaInventoryCsv(summaryCsv, detailCsv);
    const payload = {ok: true, ...parsed, fetchedAt: new Date().toISOString()};
    misaMemoryCache.set(cacheKey, {ts: Date.now(), data: payload});
    await writeMisaToStorage(storage, cacheKey, payload).catch(() => {});
    return payload;
  })();
  misaInFlight.set(cacheKey, run);
  try {
    return await run;
  } finally {
    if (misaInFlight.get(cacheKey) === run) misaInFlight.delete(cacheKey);
  }
}

function parseSimpleCsvRows(text) {
  const clean = String(text ?? '').replace(/^\uFEFF/, '');
  const rows = [];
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
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some(v => v.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    if (row.some(v => v.trim() !== '')) rows.push(row);
  }
  return rows;
}

function parseViNumber(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  const text = String(raw ?? '').trim();
  if (!text) return 0;
  const cleaned = text.replace(/\s+/g, '');
  if (/^-?\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(cleaned)) {
    return Number(cleaned.replace(/\./g, '').replace(',', '.')) || 0;
  }
  if (/^-?\d+(?:,\d+)?$/.test(cleaned)) {
    return Number(cleaned.replace(',', '.')) || 0;
  }
  return Number(cleaned.replace(/,/g, '')) || 0;
}

export function parseMisaInventoryRows(sumRows, detRows = []) {
  if (!Array.isArray(sumRows) || sumRows.length < 2) {
    throw new SellerError('Dữ liệu bảng TongHop_SKU kho MISA trống hoặc sai định dạng.', 502);
  }
  const sumHeaders = sumRows[0].map(h => stripAccents(h).replace(/[^a-z0-9]+/g, ' ').trim());
  const col = patterns => {
    for (const p of patterns) {
      const idx = sumHeaders.findIndex(h => p.test(h));
      if (idx >= 0) return idx;
    }
    return -1;
  };
  const cCode = col([/^ma hang$/]);
  const cName = col([/^ten hang$/]);
  const cUnit = col([/^dvt$/]);
  const cStock = col([/^sl ton/]);
  const cStockVal = col([/^gia tri ton/]);
  const cCost = col([/^don gia von ton/]);
  const cBase = col([/^don gia goc/]);
  const cImportPrice = col([/^don gia nhap thuc te/]);
  const cImportDate = col([/^ngay nhap gan nhat/]);
  const cInvoicePrice = col([/^don gia hoa don/]);
  const cSellPrice = col([/^don gia ban gan nhat/]);
  const cSellDate = col([/^ngay xuat gan nhat/]);
  const cSold30 = col([/^sl xuat 30 ngay/]);
  const cExpiry = col([/^han sd gan nhat/]);
  if (cCode < 0 || cName < 0) {
    throw new SellerError('Không tìm thấy cột Mã hàng / Tên hàng trong bảng kho MISA.', 502);
  }

  // Optional detail tab (GiaTon_API) enriches warehouse names and last MISA sync timestamp.
  const whByCode = new Map();
  const allWarehouses = new Set();
  let updatedAt = '';
  if (Array.isArray(detRows) && detRows.length >= 2) {
    const detHeaders = detRows[0].map(h => stripAccents(h).replace(/[^a-z0-9]+/g, ' ').trim());
    const dCode = detHeaders.findIndex(h => /^ma hang$/.test(h));
    const dWh = detHeaders.findIndex(h => /^kho$/.test(h));
    const dStock = detHeaders.findIndex(h => /^sl ton/.test(h));
    const dUpdated = detHeaders.findIndex(h => /^cap nhat luc/.test(h));
    for (const r of detRows.slice(1)) {
      if (!Array.isArray(r)) continue;
      const code = dCode >= 0 ? cleanLine(r[dCode], 40) : '';
      const wh = dWh >= 0 ? cleanLine(r[dWh], 120) : '';
      if (!updatedAt && dUpdated >= 0 && r[dUpdated]) updatedAt = cleanLine(r[dUpdated], 40);
      if (code && wh) {
        allWarehouses.add(wh);
        const qty = dStock >= 0 ? parseViNumber(r[dStock]) : 0;
        if (!whByCode.has(code)) whByCode.set(code, new Set());
        if (qty > 0 || !whByCode.get(code).size) whByCode.get(code).add(wh);
      }
    }
  }

  const items = [];
  let inStockCount = 0;
  for (const r of sumRows.slice(1)) {
    if (!Array.isArray(r)) continue;
    const code = cleanLine(r[cCode], 40);
    const name = cleanLine(r[cName], 220);
    if (!code || !name) continue;
    const stock = cStock >= 0 ? parseViNumber(r[cStock]) : 0;
    if (stock > 0) inStockCount++;
    items.push({
      code,
      name,
      unit: cUnit >= 0 ? cleanLine(r[cUnit], 40) : '',
      stock,
      stockValue: cStockVal >= 0 ? Math.round(parseViNumber(r[cStockVal])) : 0,
      costPrice: cCost >= 0 ? Math.round(parseViNumber(r[cCost])) : 0,
      basePrice: cBase >= 0 ? Math.round(parseViNumber(r[cBase])) : 0,
      lastImportPrice: cImportPrice >= 0 ? Math.round(parseViNumber(r[cImportPrice])) : 0,
      lastImportDate: cImportDate >= 0 ? cleanLine(r[cImportDate], 30) : '',
      invoicePrice: cInvoicePrice >= 0 ? Math.round(parseViNumber(r[cInvoicePrice])) : 0,
      lastSellPrice: cSellPrice >= 0 ? Math.round(parseViNumber(r[cSellPrice])) : 0,
      lastSellDate: cSellDate >= 0 ? cleanLine(r[cSellDate], 30) : '',
      sold30d: cSold30 >= 0 ? parseViNumber(r[cSold30]) : 0,
      nearestExpiry: cExpiry >= 0 ? cleanLine(r[cExpiry], 30) : '',
      warehouses: [...(whByCode.get(code) || [])],
    });
    if (items.length >= MAX_MISA_ITEMS) break;
  }

  return {
    updatedAt,
    warehouses: [...allWarehouses].sort((a, b) => a.localeCompare(b, 'vi')),
    total: items.length,
    inStockCount,
    items,
  };
}

export function parseMisaInventoryCsv(summaryCsv, detailCsv = '') {
  return parseMisaInventoryRows(parseSimpleCsvRows(summaryCsv), detailCsv ? parseSimpleCsvRows(detailCsv) : []);
}

function validateMisaItem(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const code = cleanLine(raw.code, 40);
  const name = cleanLine(raw.name, 220);
  if (!code || !name) return null;
  const num = v => {
    const n = Number(v);
    return Number.isFinite(n) && n >= -1e12 && n <= 1e14 ? Math.round(n) : 0;
  };
  const stock = Math.max(0, num(raw.stock));
  const warehouses = Array.isArray(raw.warehouses)
    ? [...new Set(raw.warehouses.map(w => cleanLine(w, 120)).filter(Boolean))].slice(0, 20)
    : [];
  return {
    code,
    name,
    unit: cleanLine(raw.unit, 40),
    stock,
    stockValue: num(raw.stockValue),
    costPrice: num(raw.costPrice),
    basePrice: num(raw.basePrice),
    lastImportPrice: num(raw.lastImportPrice),
    lastImportDate: cleanLine(raw.lastImportDate, 30),
    invoicePrice: num(raw.invoicePrice),
    lastSellPrice: num(raw.lastSellPrice),
    lastSellDate: cleanLine(raw.lastSellDate, 30),
    sold30d: Math.max(0, num(raw.sold30d)),
    nearestExpiry: cleanLine(raw.nearestExpiry, 30),
    warehouses,
  };
}

export async function storeAuthenticatedMisaSnapshot(storage, body) {
  let parsed;
  if (Array.isArray(body?.summaryRows)) {
    parsed = parseMisaInventoryRows(body.summaryRows, Array.isArray(body.detailRows) ? body.detailRows : []);
  } else if (Array.isArray(body?.items)) {
    if (!body.items.length || body.items.length > MAX_MISA_ITEMS) {
      throw new SellerError(`Số lượng dòng kho MISA không hợp lệ (1–${MAX_MISA_ITEMS}).`, 400);
    }
    const items = [];
    const whSet = new Set(Array.isArray(body.warehouses) ? body.warehouses.map(w => cleanLine(w, 120)).filter(Boolean) : []);
    let inStockCount = 0;
    for (const raw of body.items) {
      const item = validateMisaItem(raw);
      if (!item) continue;
      if (item.stock > 0) inStockCount++;
      for (const w of item.warehouses) whSet.add(w);
      items.push(item);
    }
    if (!items.length) throw new SellerError('Không có dòng sản phẩm MISA hợp lệ.', 400);
    parsed = {
      updatedAt: cleanLine(body.updatedAt, 40),
      warehouses: [...whSet].sort((a, b) => a.localeCompare(b, 'vi')),
      total: items.length,
      inStockCount,
      items,
    };
  } else {
    throw new SellerError('Thiếu dữ liệu kho MISA hợp lệ (items hoặc summaryRows).', 400);
  }
  const fetchedAt = new Date().toISOString();
  const payload = {ok: true, ...parsed, fetchedAt};
  misaMemoryCache.set(AUTH_MISA_CACHE_KEY, {ts: Date.now(), data: payload});
  await writeMisaToStorage(storage, AUTH_MISA_CACHE_KEY, payload);
  return {
    ok: true,
    total: parsed.total,
    inStockCount: parsed.inStockCount,
    warehouses: parsed.warehouses,
    updatedAt: parsed.updatedAt,
    fetchedAt,
  };
}
