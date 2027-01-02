import {
  stripAccents, parseCsv, parseXlsx, parseJsonTable,
  detectHeaderMapping, normalizeImportRows, exportProductsToCsv,
  exportCustomersToMisaXlsx, exportCustomersToCsv, exportOrdersToMisaXlsx, suggestMisaCustomerCode,
  exportAffiliateToXlsx,
} from './spreadsheet.js?v=20270102-affiliate-3';
import {renderQrToDataUrl} from './qrcode.js?v=20270102-affiliate-3';

const CFG = window.ANTIN_SELLER_CONFIG || {};
const API_BASE = String(CFG.API_BASE || '').replace(/\/+$/, '');
const STOREFRONT_URL = String(CFG.STOREFRONT_URL || 'https://antinpharma.vn').replace(/\/+$/, '');
const THUOCRE_URL = String(CFG.THUOCRE_URL || 'https://thuocre.vn').replace(/\/+$/, '');
const CATEGORIES = Array.isArray(CFG.CATEGORIES) && CFG.CATEGORIES.length
  ? CFG.CATEGORIES
  : ['Thuốc kê đơn', 'Thuốc không kê đơn', 'Thực phẩm chức năng', 'Dược mỹ phẩm', 'Thiết bị và vật tư y tế', 'Hàng tiêu dùng', 'Khác'];
const TOKEN_KEY = 'antin-seller-token-v1';
const HINT_KEY = 'antin-seller-hint-v2';
const BOOT_CACHE_KEY = 'antin-seller-boot-cache-v1';
const CATALOGUE_CACHE_KEY = 'antin-seller-catalogue-cache-v1';
const BOOT_CACHE_MAX_AGE = 30 * 60000;
const COOKIE_MODE = (() => {
  try {
    const apiHost = new URL(API_BASE).hostname.toLowerCase();
    const pageHost = location.hostname.toLowerCase();
    return location.protocol === 'https:' && apiHost === 'api.antinpharma.vn' &&
      (pageHost === 'sellercenter.antinpharma.vn' || pageHost.endsWith('.antinpharma.vn'));
  } catch {
    return false;
  }
})();
let productSearchTimer = null;
let reportSearchTimer = null;

const state = {
  token: '',
  cookieAuth: false,
  admin: null,
  view: 'products',
  baseProducts: [],
  sheetPrices: {},
  thuocrePrices: {},
  thuocrePricesUpdatedAt: null,
  thuocreDnStocks: {},
  thuocreLotsMeta: null,
  overrides: {},
  drafts: [],
  poolCount: 0,
  overlayVersion: 0,
  overlayUpdatedAt: null,
  pricesUpdatedAt: null,
  sheetSyncStatus: null,
  products: [],
  productMap: new Map(),
  // Product list filters
  search: '',
  category: 'all',
  source: 'all',
  statusTab: 'all',
  page: 1,
  pageSize: 25,
  selectedIds: new Set(),
  inlinePriceId: null,
  // Catalog picker modal
  pickerScope: 'all',
  pickerQuery: '',
  pickerPage: 1,
  pickerPageSize: 5,
  pickerPoolItems: [],
  pickerPoolTotal: 0,
  pickerTimer: null,
  // Import state
  importTable: null,
  importSourceName: '',
  importMapping: null,
  importNormalized: null,
  // Orders & Customers cache
  orders: null,
  orderSearch: '',
  orderSiteFilter: 'all',
  orderFromDate: '',
  orderToDate: '',
  selectedOrderIds: new Set(),
  customers: null,
  customerMap: new Map(),
  customerSearch: '',
  customerSiteFilter: 'all',
  customerEntityFilter: 'all',
  customerReviewFilter: 'all',
  activeCustomerId: '',
  // MISA & 2-Warehouse Stock Rule (Kho Đà Nẵng = MISA - BD; Tổng = ĐN + BD < 10 => out_of_stock)
  bdStocks: {},
  bdStocksUpdatedAt: null,
  minTotalStock: 10,
  misaStocks: {},
  misaStocksLoaded: false,
  misaTotal: 0,
  misaInStockCount: 0,
  misaItems: [],
  misaMap: new Map(),
  misaWarehouses: [],
  misaUpdatedAt: '',
  misaLoading: false,
  misaLoaded: false,
  misaError: '',
  misaFilter: 'all', // 'all' | 'in_stock' | 'not_on_web' | 'on_web' | 'zero'
  misaWarehouse: 'all',
  selectedMisaCodes: new Set(),
  // Stock Report view
  reportSearch: '',
  reportFilter: 'all', // 'all' | 'in_stock' | 'out_of_stock' | 'low_1_9' | 'has_dn' | 'has_bd' | 'saved_by_dn' | 'misa_lag' | 'mismatch'
  reportSort: 'total_desc',
  reportPage: 1,
  reportPageSize: 30,
  // Pharma Brand Advertising Banners
  banners: [],
  bannersIntervalSec: 5,
  bannersUpdatedAt: null,
  bannersDirty: false,
  // Direct Google Drive Data sàn Sync
  sheetSync: null,
  sheetWebhookSecret: '',
  // Affiliate program (Tiếp thị liên kết)
  affiliate: null,
  affiliateLoadedAt: 0,
  affiliateLoading: false,
  affiliateSearch: '',
  affiliatePage: 1,
  affiliatePageSize: 10,
  affiliateQrUrl: '',
  affiliateQrLink: '',
};

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, m => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[m]));

function toast(message, type = 'ok') {
  const stack = $('toastStack');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => { el.remove(); }, 3800);
}

function formatDateTime(iso) {
  if (!iso) return 'Chưa có';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return String(iso);
  return new Date(ts).toLocaleString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric',
  });
}

function resolveImgUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  if (raw.startsWith('/media/')) return API_BASE + raw;
  if (raw.startsWith('images/')) return `${STOREFRONT_URL}/${raw}`;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:') return parsed.href;
  } catch {}
  return '';
}

function parsePricePreview(raw) {
  const txt = String(raw ?? '').trim();
  if (!txt) return '';
  if (/^li[eê]n\s*h[eệ]$/i.test(txt)) return 'Liên hệ';
  const digits = txt.replace(/[.,\sđ₫vnd]/gi, '');
  if (!/^\d+$/.test(digits)) return 'Giá chưa đúng định dạng';
  const num = Number(digits);
  if (!Number.isSafeInteger(num) || num <= 0) return 'Giá phải lớn hơn 0đ';
  return num.toLocaleString('vi-VN') + 'đ';
}

function getGroupLabel(product) {
  if (window.ANTIN_GROUPS?.groupFor) {
    try { return window.ANTIN_GROUPS.groupFor(product)?.label || 'Chưa phân nhóm'; } catch {}
  }
  return product.group || 'Chưa phân nhóm';
}

// ============================================================
// API CLIENT
// ============================================================
async function apiPost(path, body = {}, {auth = true} = {}) {
  const headers = {'Content-Type': 'application/json'};
  if (auth && state.token) headers.Authorization = `Bearer ${state.token}`;
  const payload = COOKIE_MODE && path === '/seller/login' ? {...body, authMode: 'cookie'} : body;
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    credentials: COOKIE_MODE ? 'include' : 'omit',
    signal: AbortSignal.timeout(45000),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && auth) {
    clearSession();
    showLogin('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
    throw new Error(data.error || 'Phiên đăng nhập đã hết hạn.');
  }
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `Yêu cầu thất bại (HTTP ${res.status}).`);
  }
  return data;
}

function saveSession(token) {
  if (COOKIE_MODE) {
    state.token = '';
    state.cookieAuth = true;
    try { localStorage.setItem(HINT_KEY, '1'); localStorage.removeItem(TOKEN_KEY); } catch {}
    return;
  }
  state.token = token || '';
  state.cookieAuth = false;
  try { localStorage.setItem(TOKEN_KEY, state.token); } catch {}
}

function clearSession() {
  state.token = '';
  state.cookieAuth = false;
  state.admin = null;
  try { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(HINT_KEY); } catch {}
  try { sessionStorage.removeItem(BOOT_CACHE_KEY); } catch {}
}

function saveBootCache() {
  const sessionKey = state.cookieAuth ? 'cookie' : state.token.slice(0, 12);
  if (!sessionKey || !state.baseProducts.length) return;
  try {
    sessionStorage.setItem(BOOT_CACHE_KEY, JSON.stringify({
      ts: Date.now(),
      tokenPrefix: sessionKey,
      admin: state.admin,
      sheetPrices: state.sheetPrices,
      thuocrePrices: state.thuocrePrices,
      thuocrePricesUpdatedAt: state.thuocrePricesUpdatedAt,
      thuocreDnStocks: state.thuocreDnStocks,
      thuocreLotsMeta: state.thuocreLotsMeta,
      bdStocks: state.bdStocks,
      bdStocksUpdatedAt: state.bdStocksUpdatedAt,
      minTotalStock: state.minTotalStock,
      misaStocks: state.misaStocksLoaded ? state.misaStocks : null,
      misaSummary: state.misaStocksLoaded ? {
        updatedAt: state.misaUpdatedAt,
        total: state.misaTotal,
        inStockCount: state.misaInStockCount,
        warehouses: state.misaWarehouses,
      } : null,
      sheetSync: state.sheetSync,
      sheetSyncStatus: state.sheetSyncStatus,
      overrides: state.overrides,
      drafts: state.drafts,
      poolCount: state.poolCount,
      banners: state.banners,
      bannersIntervalSec: state.bannersIntervalSec,
      bannersUpdatedAt: state.bannersUpdatedAt,
      overlayVersion: state.overlayVersion,
      overlayUpdatedAt: state.overlayUpdatedAt,
      pricesUpdatedAt: state.pricesUpdatedAt,
    }));
  } catch {}
}

function restoreBootCache(sessionKey) {
  if (!sessionKey) return false;
  try {
    const raw = sessionStorage.getItem(BOOT_CACHE_KEY);
    const cat = readCatalogueCache();
    if (!raw || !cat?.products?.length) return false;
    const snap = JSON.parse(raw);
    if (!snap || snap.tokenPrefix !== sessionKey) return false;
    if (!Number.isFinite(snap.ts) || Date.now() - snap.ts > BOOT_CACHE_MAX_AGE) return false;
    state.admin = snap.admin || null;
    state.baseProducts = cat.products;
    state.sheetPrices = snap.sheetPrices || {};
    state.thuocrePrices = snap.thuocrePrices || {};
    state.thuocrePricesUpdatedAt = snap.thuocrePricesUpdatedAt || null;
    state.thuocreDnStocks = snap.thuocreDnStocks || {};
    state.thuocreLotsMeta = snap.thuocreLotsMeta || null;
    state.bdStocks = snap.bdStocks || {};
    state.bdStocksUpdatedAt = snap.bdStocksUpdatedAt || null;
    state.minTotalStock = Number.isInteger(snap.minTotalStock) && snap.minTotalStock > 0 ? snap.minTotalStock : 10;
    if (snap.misaStocks && typeof snap.misaStocks === 'object') {
      state.misaStocks = snap.misaStocks;
      state.misaStocksLoaded = true;
    }
    if (snap.misaSummary) {
      state.misaUpdatedAt = snap.misaSummary.updatedAt || '';
      state.misaTotal = snap.misaSummary.total || 0;
      state.misaInStockCount = snap.misaSummary.inStockCount || 0;
      state.misaWarehouses = Array.isArray(snap.misaSummary.warehouses) ? snap.misaSummary.warehouses : [];
    }
    state.sheetSync = snap.sheetSync || null;
    state.sheetSyncStatus = snap.sheetSyncStatus || null;
    state.overrides = snap.overrides || {};
    state.drafts = Array.isArray(snap.drafts) ? snap.drafts : [];
    state.poolCount = snap.poolCount || 0;
    state.banners = Array.isArray(snap.banners) ? snap.banners : [];
    state.bannersIntervalSec = Number.isInteger(snap.bannersIntervalSec) ? snap.bannersIntervalSec : 5;
    state.bannersUpdatedAt = snap.bannersUpdatedAt || null;
    state.overlayVersion = snap.overlayVersion || 0;
    state.overlayUpdatedAt = snap.overlayUpdatedAt || null;
    state.pricesUpdatedAt = snap.pricesUpdatedAt || null;
    $('adminDisplayName').textContent = state.admin?.name || 'An Tín Pharma';
    return true;
  } catch {
    return false;
  }
}

function readCatalogueCache() {
  try {
    const raw = localStorage.getItem(CATALOGUE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.etag === 'string' && parsed.etag && Array.isArray(parsed.products) && parsed.products.length) {
      return parsed;
    }
  } catch {}
  return null;
}

function writeCatalogueCache(etag, products) {
  if (!etag || !Array.isArray(products) || !products.length) return;
  try {
    localStorage.setItem(CATALOGUE_CACHE_KEY, JSON.stringify({etag, products, ts: Date.now()}));
  } catch {}
}

function showLogin(errorMsg = '') {
  $('appShell').hidden = true;
  $('loginGate').hidden = false;
  const errEl = $('loginError');
  if (errorMsg) { errEl.textContent = errorMsg; errEl.hidden = false; }
  else { errEl.hidden = true; }
  $('loginPassword').value = '';
  $('loginPassword').focus();
}

function showApp() {
  $('loginGate').hidden = true;
  $('appShell').hidden = false;
}

// ============================================================
// DATA MERGING
// ============================================================
function rebuildProducts() {
  const baseById = new Map();
  const list = [];

  for (const base of state.baseProducts) {
    const id = String(base.productId);
    baseById.set(id, base);
    const over = state.overrides[id];
    const sheetPrice = state.sheetPrices[id] || base.price || 'Liên hệ';
    const isManualPrice = Boolean(over && (over.mode === 'custom' || over.priceMode === 'manual'));
    const priceSyncedToDrive = isManualPrice && Boolean(
      over?.priceSyncedAt && (!over?.priceUpdatedAt || over.priceSyncedAt >= over.priceUpdatedAt)
    );
    const priceSourceKind = isManualPrice
      ? (priceSyncedToDrive ? 'manual_drive' : 'manual_web')
      : 'drive_daily';
    const priceSourceLabel = priceSourceKind === 'drive_daily'
      ? 'Giá Drive Daily'
      : priceSourceKind === 'manual_drive'
        ? 'Giá tự chỉnh (Đã lưu Drive)'
        : 'Giá tự chỉnh (Web)';
    const sheetPriceAtEdit = over?.sheetPriceAtEdit || '';
    const drivePriceChangedAfterEdit = Boolean(isManualPrice && sheetPriceAtEdit && sheetPrice && sheetPrice !== sheetPriceAtEdit);
    // Stock ALWAYS follows Kho Bình Dương (BD) & Kho Đà Nẵng (MISA - BD) calculation.
    const hasAnyMisa = state.misaLoaded || state.misaStocksLoaded;
    const liveStock = hasAnyMisa ? getStockInfo(id) : null;
    const availability = liveStock ? liveStock.ruleState : (base.availability || 'unknown');
    const next = {
      productId: id,
      name: over?.name || base.name || 'Đang cập nhật',
      brand: over?.brand || base.brand || '',
      category: over?.category || base.category || 'Khác',
      spec: over?.spec || base.spec || '',
      active: over?.active || base.active || '',
      indication: over?.indication || base.indication || '',
      image: over?.image || base.image || '',
      imageThumb: (over?.image && over.image !== base.image) ? (over.imageThumb || '') : (over?.imageThumb || base.imageThumb || ''),
      imageRetina: (over?.image && over.image !== base.image) ? (over.imageRetina || '') : (over?.imageRetina || base.imageRetina || ''),
      visible: over?.visible !== undefined ? over.visible !== false : base.visible !== false,
      availability,
      warehouses: null,
      baseWarehouses: base.warehouses || null,
      sheetSync: over?.sheetSync || null,
      group: over?.group || '',
      departments: Array.isArray(over?.departments) ? over.departments : [],
      regNumber: over?.regNumber || '',
      origin: over?.origin || '',
      skuCode: over?.skuCode || '',
      note: over?.note || '',
      inSheet: true,
      mode: over ? over.mode : 'sheet',
      source: over ? 'override' : 'sheet',
      sourceLabel: over ? (isManualPrice ? 'Ghi đè giá' : 'Chỉnh thông tin') : 'Theo Drive Daily',
      priceMode: isManualPrice ? 'manual' : 'auto',
      priceSourceKind,
      priceSourceLabel,
      priceUpdatedAt: over?.priceUpdatedAt || '',
      priceSyncedAt: over?.priceSyncedAt || '',
      sheetPriceAtEdit,
      drivePriceChangedAfterEdit,
      stockMode: 'auto',
      sheetPrice,
      resolvedPrice: isManualPrice ? (over.price || 'Liên hệ') : sheetPrice,
      updatedAt: over?.updatedAt || '',
    };
    next.sellState = !next.visible ? 'hidden' : next.availability === 'out_of_stock' ? 'out_of_stock' : 'in_stock';
    next.groupLabel = getGroupLabel(next);
    next.haystack = stripAccents([next.productId, next.skuCode, next.name, next.brand, next.category, next.active, next.spec, next.groupLabel].join(' '));
    list.push(next);
  }

  const customs = [];
  for (const over of Object.values(state.overrides)) {
    const id = String(over?.productId || '');
    if (!id || baseById.has(id) || over.mode !== 'custom') continue;
    const hasAnyMisa = state.misaLoaded || state.misaStocksLoaded;
    const liveStock = hasAnyMisa ? getStockInfo(id) : null;
    const availability = liveStock ? liveStock.ruleState : (over.availability || 'in_stock');
    const priceSyncedToDrive = Boolean(
      (over.priceSyncedAt && (!over.priceUpdatedAt || over.priceSyncedAt >= over.priceUpdatedAt))
      || over.sheetSync?.status === 'synced'
    );
    const priceSourceKind = priceSyncedToDrive ? 'manual_drive' : 'manual_web';
    const priceSourceLabel = priceSyncedToDrive ? 'Giá tự chỉnh (Đã lưu Drive)' : 'Giá tự chỉnh (Web)';
    const item = {
      productId: id,
      name: over.name || 'Đang cập nhật',
      brand: over.brand || '',
      category: over.category || 'Khác',
      spec: over.spec || '',
      active: over.active || '',
      indication: over.indication || '',
      image: over.image || '',
      imageThumb: over.imageThumb || '',
      imageRetina: over.imageRetina || '',
      visible: over.visible !== false,
      availability,
      warehouses: null,
      baseWarehouses: null,
      sheetSync: over.sheetSync || null,
      group: over.group || '',
      departments: Array.isArray(over.departments) ? over.departments : [],
      regNumber: over.regNumber || '',
      origin: over.origin || '',
      skuCode: over.skuCode || '',
      note: over.note || '',
      inSheet: false,
      mode: 'custom',
      source: 'custom',
      sourceLabel: 'Tự thêm',
      priceMode: 'manual',
      priceSourceKind,
      priceSourceLabel,
      priceUpdatedAt: over.priceUpdatedAt || over.updatedAt || '',
      priceSyncedAt: over.priceSyncedAt || over.sheetSync?.syncedAt || '',
      sheetPriceAtEdit: '',
      drivePriceChangedAfterEdit: false,
      stockMode: 'auto',
      sheetPrice: '',
      resolvedPrice: over.price || 'Liên hệ',
      updatedAt: over.updatedAt || over.createdAt || '',
    };
    item.sellState = !item.visible ? 'hidden' : item.availability === 'out_of_stock' ? 'out_of_stock' : 'in_stock';
    item.groupLabel = getGroupLabel(item);
    item.haystack = stripAccents([item.productId, item.skuCode, item.name, item.brand, item.category, item.active, item.spec, item.groupLabel].join(' '));
    customs.push(item);
  }
  customs.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));

  state.products = [...customs, ...list];
  state.productMap = new Map(state.products.map(p => [p.productId, p]));

  // Populate brand autocomplete & category dropdowns
  const brands = [...new Set(state.products.map(p => p.brand).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'vi'));
  $('brandDatalist').innerHTML = brands.map(b => `<option value="${esc(b)}">`).join('');

  const catList = [...new Set([...CATEGORIES, ...state.products.map(p => p.category).filter(Boolean)])];
  if ($('categoryDatalist')) {
    $('categoryDatalist').innerHTML = catList.map(c => `<option value="${esc(c)}">`).join('');
  }
  const currentCat = $('filterCategory').value || 'all';
  $('filterCategory').innerHTML = '<option value="all">Tất cả danh mục</option>' + catList.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  $('filterCategory').value = catList.includes(currentCat) ? currentCat : 'all';

  const curFormCat = $('fCategory').value;
  $('fCategory').innerHTML = catList.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  if (curFormCat && catList.includes(curFormCat)) $('fCategory').value = curFormCat;

  updateSidebarBadges();
}

function updateSidebarBadges() {
  $('navProductsCount').textContent = state.products.length;
  $('navPoolCount').textContent = state.poolCount;
  $('navDraftsCount').textContent = state.drafts.length;
  $('importPoolBadge').textContent = state.poolCount;
  $('pickerPoolCount').textContent = state.poolCount;
  if ($('pickerMisaCount')) $('pickerMisaCount').textContent = state.misaLoaded ? state.misaItems.length : state.misaTotal;
  const mismatchEl = $('navMismatchCount');
  if (mismatchEl) {
    const mismatchCount = (state.misaLoaded || state.misaStocksLoaded) ? getRuleMismatchedProducts().length : 0;
    mismatchEl.textContent = mismatchCount;
    mismatchEl.hidden = mismatchCount === 0;
  }
  if ($('navBannersCount')) $('navBannersCount').textContent = state.banners.filter(b => b.active !== false).length;
  $('liveStatusText').textContent = state.overlayVersion ? `Realtime · v${state.overlayVersion}` : 'Realtime';
  $('sidebarVersion').textContent = state.overlayUpdatedAt
    ? `Cập nhật: ${formatDateTime(state.overlayUpdatedAt)}`
    : 'Chưa có ghi đè thủ công';
}

function initClassificationSelectors() {
  const groupSelect = $('fGroup');
  if (window.ANTIN_GROUPS?.sections) {
    groupSelect.innerHTML = '<option value="">Giữ mặc định (hoặc Chưa phân nhóm)</option>' +
      window.ANTIN_GROUPS.sections.map(sec =>
        `<optgroup label="${esc(sec.label)}">${sec.children.map(g => `<option value="${esc(g.id)}">${esc(g.label)}</option>`).join('')}</optgroup>`
      ).join('');
  }
  const deptBox = $('fDepartments');
  if (window.ANTIN_DEPARTMENTS?.definitions) {
    deptBox.innerHTML = window.ANTIN_DEPARTMENTS.definitions.map(d =>
      `<label class="dept-chip"><input type="checkbox" name="dept" value="${esc(d.id)}"><span>${esc(d.label)}</span></label>`
    ).join('');
  } else {
    deptBox.innerHTML = '<span class="muted-sm">Chưa tải được danh sách chuyên khoa.</span>';
  }
}

async function loadBootstrap({silent = false, forceFreshCatalogue = false} = {}) {
  if (!silent) $('globalLoading').hidden = false;
  try {
    // Single Cloudflare Edge round-trip with catalogueEtag deduplication:
    // avoids 10s+ Vietnam ISP timeouts to unproxied GitHub Pages and skips 500 KB re-transfer when unchanged.
    const cachedCat = forceFreshCatalogue ? null : readCatalogueCache();
    const boot = await apiPost('/seller/bootstrap', {
      includeCatalogue: true,
      includeStatus: true,
      catalogueEtag: cachedCat?.etag || undefined,
      refreshCatalogue: forceFreshCatalogue,
    });
    state.admin = boot.admin;
    if (boot.baseProductsUnchanged && cachedCat?.products?.length) {
      state.baseProducts = cachedCat.products;
    } else if (Array.isArray(boot.baseProducts) && boot.baseProducts.length) {
      state.baseProducts = boot.baseProducts;
      if (boot.catalogueEtag) writeCatalogueCache(boot.catalogueEtag, boot.baseProducts);
    } else if (cachedCat?.products?.length) {
      state.baseProducts = cachedCat.products;
    } else {
      state.baseProducts = [];
    }
    state.sheetPrices = boot.sheetPrices || {};
    state.thuocrePrices = boot.thuocrePrices || {};
    state.thuocrePricesUpdatedAt = boot.thuocrePricesUpdatedAt || null;
    state.thuocreDnStocks = boot.thuocreDnStocks || {};
    state.thuocreLotsMeta = boot.thuocreLotsMeta || null;
    state.bdStocks = boot.bdStocks || {};
    state.bdStocksUpdatedAt = boot.bdStocksUpdatedAt || null;
    state.minTotalStock = Number.isInteger(boot.minTotalStock) && boot.minTotalStock > 0 ? boot.minTotalStock : 10;
    if (boot.misaStocks && typeof boot.misaStocks === 'object') {
      state.misaStocks = boot.misaStocks;
      state.misaStocksLoaded = true;
    }
    if (boot.misaSummary) {
      state.misaUpdatedAt = boot.misaSummary.updatedAt || state.misaUpdatedAt;
      state.misaTotal = boot.misaSummary.total || state.misaTotal;
      state.misaInStockCount = boot.misaSummary.inStockCount || state.misaInStockCount;
      if (Array.isArray(boot.misaSummary.warehouses) && boot.misaSummary.warehouses.length && !state.misaWarehouses.length) {
        state.misaWarehouses = boot.misaSummary.warehouses;
      }
    }
    state.sheetSync = boot.sheetSync || null;
    state.overrides = boot.overrides || {};
    state.drafts = boot.drafts || [];
    state.poolCount = boot.poolCount || 0;
    state.banners = Array.isArray(boot.banners) ? boot.banners : [];
    state.bannersIntervalSec = Number.isInteger(boot.bannersIntervalSec) ? boot.bannersIntervalSec : 5;
    state.bannersUpdatedAt = boot.bannersUpdatedAt || null;
    state.bannersDirty = false;
    state.overlayVersion = boot.overlayVersion || 0;
    state.overlayUpdatedAt = boot.overlayUpdatedAt || null;
    state.pricesUpdatedAt = boot.pricesUpdatedAt || null;
    if (boot.sheetSyncStatus) state.sheetSyncStatus = boot.sheetSyncStatus;

    $('adminDisplayName').textContent = state.admin?.name || 'An Tín Pharma';
    rebuildProducts();
    renderCurrentView();
    saveBootCache();
    if (boot.catalogueError) toast(`Cảnh báo: ${boot.catalogueError}`, 'err');
    // Only fetch full 500 KB MISA table immediately if DO hasn't persisted misaStocks yet or user is on MISA tab.
    if (!state.misaStocksLoaded || (state.view === 'products' && state.statusTab === 'misa' && !state.misaLoaded)) {
      void loadMisaInventory({refresh: false, silent: true});
    }
  } catch (err) {
    if (!state.token) return;
    toast(err.message || 'Không tải được dữ liệu Seller Center.', 'err');
  } finally {
    $('globalLoading').hidden = true;
  }
}

async function loadMisaInventory({refresh = false, silent = false} = {}) {
  if (state.misaLoading) return;
  state.misaLoading = true;
  state.misaError = '';
  if (state.view === 'products' && state.statusTab === 'misa') renderProductList();
  try {
    const res = await apiPost('/seller/misa', {refresh});
    state.misaItems = (res.items || []).map(item => ({
      ...item,
      haystack: stripAccents([item.code, item.name, item.unit, ...(item.warehouses || [])].join(' ')),
    }));
    state.misaMap = new Map(state.misaItems.map(item => [String(item.code), item]));
    const fastStocks = {};
    for (const item of state.misaItems) {
      fastStocks[String(item.code)] = Math.max(0, Math.round(Number(item.stock) || 0));
    }
    state.misaStocks = fastStocks;
    state.misaStocksLoaded = true;
    state.misaTotal = state.misaItems.length;
    state.misaInStockCount = state.misaItems.filter(i => i.stock > 0).length;
    state.misaWarehouses = Array.isArray(res.warehouses) ? res.warehouses : [];
    state.misaUpdatedAt = res.updatedAt || '';
    state.misaLoaded = true;

    const whSel = $('misaWarehouseFilter');
    if (whSel) {
      const prev = state.misaWarehouse;
      whSel.innerHTML = '<option value="all">Tất cả kho MISA</option>' +
        state.misaWarehouses.map(w => `<option value="${esc(w)}">${esc(w)}</option>`).join('');
      whSel.value = state.misaWarehouses.includes(prev) ? prev : 'all';
    }
    updateSidebarBadges();
    rebuildProducts();
    renderCurrentView();
    saveBootCache();
    if ($('catalogPickerDialog')?.open) void refreshPickerResults();
    if (refresh && !silent) toast(`Đã đồng bộ ${state.misaItems.length.toLocaleString('vi-VN')} sản phẩm từ kho MISA.`);
  } catch (err) {
    state.misaError = err.message || 'Không tải được dữ liệu kho MISA.';
    if (!silent) toast(state.misaError, 'err');
    if (state.view === 'products' && state.statusTab === 'misa') renderProductList();
  } finally {
    state.misaLoading = false;
  }
}

function guessCategoryFromMisa(item) {
  const wh = stripAccents((item.warehouses || []).join(' '));
  const name = stripAccents(item.name || '');
  if (wh.includes('thuc pham chuc nang') || wh.includes('my pham')) {
    if (/(sua rua mat|kem chong nang|kem duong|toner|serum|dau goi|sua tam|duong am|son|nuoc tay trang)/.test(name)) {
      return 'Dược mỹ phẩm';
    }
    return 'Thực phẩm chức năng';
  }
  if (wh.includes('khuyen mai')) return 'Hàng tiêu dùng';
  if (/(bang ca nhan|gac|que thu|bom tiem|khau trang|nhiet ke|may do|bong y te|nuoc muoi)/.test(name)) {
    return 'Thiết bị và vật tư y tế';
  }
  return 'Thuốc kê đơn';
}

function getStockInfo(productId) {
  const id = String(productId);
  const misaInfo = state.misaMap.get(id);
  const hasFastMisa = state.misaStocksLoaded && Object.hasOwn(state.misaStocks, id);
  const misa = misaInfo
    ? Math.max(0, Math.round(Number(misaInfo.stock) || 0))
    : (hasFastMisa ? Math.max(0, Math.round(Number(state.misaStocks[id]) || 0)) : 0);
  const hasBd = Object.hasOwn(state.bdStocks, id);
  const bd = hasBd ? Math.max(0, Math.round(Number(state.bdStocks[id]) || 0)) : 0;
  // Tồn thực tế Kho Đà Nẵng = Tồn MISA - Tồn kho sàn (BD).
  const daNangRaw = misa - bd;
  const daNang = Math.max(0, daNangRaw);
  const misaLag = daNangRaw < 0;
  const total = daNang + bd;
  const threshold = state.minTotalStock || 10;
  const inStockByRule = total >= threshold;
  return {
    misa, daNang, daNangRaw, misaLag, bd, total, threshold,
    inStockByRule,
    ruleState: inStockByRule ? 'in_stock' : 'out_of_stock',
    hasMisa: Boolean(misaInfo || hasFastMisa),
    hasBd,
  };
}

function getRuleMismatchedProducts() {
  return state.products.filter(p => {
    if (!p.visible) return false;
    const st = getStockInfo(p.productId);
    return p.sellState !== st.ruleState;
  });
}

function stockComboHtml(p, {showBar = false} = {}) {
  const st = getStockInfo(p.productId);
  const loaded = state.misaLoaded || state.misaStocksLoaded || st.hasBd;
  if (!loaded) return '<span class="muted-sm">Đang tải tồn…</span>';
  const low = !st.inStockByRule;
  const dnPct = st.total > 0 ? Math.round((st.daNang / st.total) * 100) : 0;
  const bdPct = st.total > 0 ? Math.max(0, 100 - dnPct) : 0;
  const formulaTip = `MISA tổng: ${st.misa.toLocaleString('vi-VN')} − Kho Bình Dương (BD): ${st.bd.toLocaleString('vi-VN')} ⇒ Kho Đà Nẵng: ${st.daNang.toLocaleString('vi-VN')}`;
  return `<div class="stock-combo" title="${esc(formulaTip)}">
    <div class="stock-total-row">
      <span class="stock-total-num ${low ? 'is-low' : ''}">${st.total.toLocaleString('vi-VN')}</span>
      <span class="stock-rule-tag ${low ? 'is-low' : ''}">${low ? `< ${st.threshold} · Hết` : 'Còn hàng'}</span>
      ${st.misaLag ? `<span class="stock-lag-tag" title="Tồn MISA (${st.misa}) đang nhỏ hơn tồn Kho Bình Dương (${st.bd}) — kiểm tra đồng bộ MISA">MISA&lt;BD</span>` : ''}
    </div>
    ${showBar && st.total > 0 ? `<div class="stock-ratio-bar" title="Tỷ lệ Kho Đà Nẵng ${dnPct}% · Kho Bình Dương ${bdPct}%"><span class="stock-ratio-dn" style="width:${dnPct}%"></span><span class="stock-ratio-bd" style="width:${bdPct}%"></span></div>` : ''}
    <div class="stock-split-chips">
      <span class="stock-chip stock-chip-dn ${st.daNang === 0 ? 'is-zero' : ''}">Đà Nẵng: <b>${st.daNang.toLocaleString('vi-VN')}</b></span>
      <span class="stock-chip stock-chip-bd ${st.bd === 0 ? 'is-zero' : ''}">Bình Dương: <b>${st.bd.toLocaleString('vi-VN')}</b></span>
    </div>
  </div>`;
}

function misaItemToEditorProduct(item) {
  const existing = state.productMap.get(String(item.code));
  if (existing) return existing;
  const st = getStockInfo(item.code);
  const suggestedPrice = item.lastSellPrice > 0
    ? Math.max(100, Math.round(item.lastSellPrice / 100) * 100).toLocaleString('vi-VN') + 'đ'
    : '';
  const noteParts = [`Kho Đà Nẵng: ${st.daNang.toLocaleString('vi-VN')} · Kho BD: ${st.bd.toLocaleString('vi-VN')} (MISA gốc ${st.misa.toLocaleString('vi-VN')})`];
  if (item.costPrice > 0) noteParts.push(`Giá vốn MISA: ${item.costPrice.toLocaleString('vi-VN')}đ`);
  if (item.nearestExpiry) noteParts.push(`HSD: ${item.nearestExpiry}`);
  return {
    productId: String(item.code),
    name: item.name,
    brand: '',
    category: guessCategoryFromMisa(item),
    spec: item.unit || '',
    sellPrice: suggestedPrice,
    availability: st.inStockByRule ? 'in_stock' : 'out_of_stock',
    visible: true,
    note: noteParts.join(' · '),
  };
}

function exportMisaToCsv(items) {
  const headers = ['ma_hang', 'ten_hang', 'dvt', 'sl_ton_misa', 'don_gia_von_ton', 'don_gia_ban_gan_nhat', 'sl_xuat_30_ngay', 'han_sd_gan_nhat', 'kho_misa', 'trang_thai_web', 'gia_tren_web'];
  const escapeCell = v => {
    const s = String(v ?? '');
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const lines = [headers.join(',')];
  for (const item of items) {
    const onWeb = state.productMap.get(String(item.code));
    const webStatus = !onWeb ? 'Chưa đăng bán' : !onWeb.visible ? 'Ngưng bán' : onWeb.availability === 'out_of_stock' ? 'Tạm hết hàng' : 'Đang bán';
    lines.push([
      item.code, item.name, item.unit, item.stock, item.costPrice || '',
      item.lastSellPrice || '', item.sold30d || 0, item.nearestExpiry || '',
      (item.warehouses || []).join('; '), webStatus, onWeb ? onWeb.resolvedPrice : '',
    ].map(escapeCell).join(','));
  }
  return '\uFEFF' + lines.join('\r\n');
}

// ============================================================
// ROUTING & NAVIGATION
// ============================================================
const BREADCRUMBS = {
  dashboard: ['Trang chủ', 'Tổng quan'],
  products: ['Trang chủ', 'Sản phẩm', 'Danh sách sản phẩm'],
  'stock-report': ['Trang chủ', 'Sản phẩm', 'Báo cáo tồn 2 kho (Đà Nẵng & BD)'],
  editor: ['Trang chủ', 'Sản phẩm', 'Thêm sản phẩm'],
  import: ['Trang chủ', 'Sản phẩm', 'Nhập từ Thuocsi / Excel'],
  drafts: ['Trang chủ', 'Sản phẩm', 'Bản nháp'],
  banners: ['Trang chủ', 'Quảng cáo hãng dược'],
  customers: ['Trang chủ', 'Khách hàng doanh nghiệp'],
  orders: ['Trang chủ', 'Đơn hàng website & MISA'],
  affiliate: ['Chương trình tiếp thị liên kết'],
  settings: ['Trang chủ', 'Cài đặt & Đồng bộ'],
};

const TOP_HASH_VIEWS = new Set(['dashboard', 'products', 'stock-report', 'import', 'drafts', 'banners', 'customers', 'orders', 'affiliate', 'settings']);

function setView(view, {customCrumb} = {}) {
  state.view = view;
  if (TOP_HASH_VIEWS.has(view) && typeof history?.replaceState === 'function') {
    const desiredHash = view === 'products' ? '' : `#${view}`;
    if (location.hash !== desiredHash) {
      try {
        history.replaceState(null, '', desiredHash || (location.pathname + location.search));
      } catch {}
    }
  }
  document.querySelectorAll('.view-section').forEach(el => {
    el.hidden = el.id !== `view-${view}`;
  });
  document.querySelectorAll('[data-view]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === view);
  });
  const crumbs = customCrumb || BREADCRUMBS[view] || ['Trang chủ'];
  $('breadcrumb').innerHTML = crumbs.map((label, idx) =>
    idx === crumbs.length - 1
      ? `<strong>${esc(label)}</strong>`
      : `<span>${esc(label)}</span><span class="sep">/</span>`
  ).join('');
  closeMobileSidebar();
  renderCurrentView();
  window.scrollTo({top: 0, behavior: 'instant'});
}

function renderCurrentView() {
  if (state.view === 'dashboard') renderDashboard();
  else if (state.view === 'products') renderProductList();
  else if (state.view === 'stock-report') renderStockReport();
  else if (state.view === 'banners') renderBannersView();
  else if (state.view === 'customers') void loadAndRenderCustomers();
  else if (state.view === 'drafts') renderDrafts();
  else if (state.view === 'orders') void loadAndRenderOrders();
  else if (state.view === 'affiliate') void loadAndRenderAffiliate();
  else if (state.view === 'settings') renderSettings();
}

function openMobileSidebar() {
  $('sidebar').classList.add('open');
  $('sidebarBackdrop').hidden = false;
}
function closeMobileSidebar() {
  $('sidebar').classList.remove('open');
  $('sidebarBackdrop').hidden = true;
}

// ============================================================
// VIEW 1: DASHBOARD
// ============================================================
function renderDashboard() {
  const total = state.products.length;
  const selling = state.products.filter(p => p.sellState === 'in_stock').length;
  const outOfStock = state.products.filter(p => p.sellState === 'out_of_stock').length;
  const hiddenCount = state.products.filter(p => p.sellState === 'hidden').length;
  const manualPriceCount = state.products.filter(p => p.priceMode === 'manual').length;
  const drivePriceCount = total - manualPriceCount;
  const noPrice = state.products.filter(p => p.visible && p.resolvedPrice === 'Liên hệ').length;

  $('dashboardKpis').innerHTML = [
    {label: 'Tổng danh mục', value: total, sub: `${noPrice} mã chưa có giá`, cls: '', tab: 'all'},
    {label: 'Còn hàng (2 kho ≥ 10)', value: selling, sub: 'Tự động tính ĐN + Bình Dương', cls: 'kpi-green', tab: 'in_stock'},
    {label: 'Hết hàng (< 10)', value: outOfStock, sub: `${hiddenCount} mã đang ẩn`, cls: 'kpi-amber', tab: 'out_of_stock'},
    {label: '✍️ Giá tự chỉnh', value: manualPriceCount, sub: 'Khóa giá riêng trên web/Drive', cls: 'kpi-brand', tab: 'price_manual'},
    {label: '🤖 Giá Drive Daily', value: drivePriceCount, sub: 'Tự cập nhật mỗi ngày 11h17', cls: 'kpi-slate', tab: 'price_drive'},
    {label: 'Danh mục kho MISA', value: state.misaLoaded ? state.misaItems.length : state.misaTotal, sub: `${(state.misaLoaded ? state.misaItems.filter(i => i.stock > 0).length : state.misaInStockCount).toLocaleString('vi-VN')} mã còn tồn`, cls: 'kpi-blue', tab: 'misa'},
  ].map(k => `
    <button type="button" class="kpi-card ${k.cls}" ${k.tab ? `data-filter-tab="${k.tab}"` : `data-view-jump="${k.jump}"`}>
      <span class="kpi-label">${esc(k.label)}</span>
      <strong class="kpi-value">${k.value.toLocaleString('vi-VN')}</strong>
      <span class="kpi-sub">${esc(k.sub)}</span>
    </button>
  `).join('');

  $('syncSummaryBody').innerHTML = renderSyncRows();

  const recent = state.products
    .filter(p => p.source !== 'sheet')
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
    .slice(0, 8);

  if (!recent.length) {
    $('recentManagedList').innerHTML = '<div class="empty-state"><strong>Chưa có sản phẩm nào chỉnh sửa qua Seller Center</strong>Mọi sản phẩm hiện đang đồng bộ tự động từ Google Sheets. Hãy bấm “+ Thêm sản phẩm mới” hoặc chỉnh trực tiếp trên Danh sách sản phẩm.</div>';
  } else {
    $('recentManagedList').innerHTML = recent.map(p => `
      <div class="recent-item">
        <div class="recent-main">
          ${thumbMarkup(p)}
          <div style="min-width:0">
            <strong>${esc(p.name)}</strong>
            <div class="prod-meta">
              <span class="id-chip">ID: ${esc(p.productId)}</span>
              <span>${esc(p.resolvedPrice)}</span>
              <span>· ${esc(formatDateTime(p.updatedAt))}</span>
            </div>
          </div>
        </div>
        <div class="row-actions">
          ${sourceBadge(p)}
          ${statusBadge(p)}
          <button type="button" class="btn btn-outline btn-sm" data-edit-id="${esc(p.productId)}">Sửa</button>
        </div>
      </div>
    `).join('');
  }
}

function renderSyncRows() {
  const s = state.sheetSyncStatus;
  return `
    <div class="sync-row"><span>Website công khai</span><strong><a href="${esc(STOREFRONT_URL)}" target="_blank" rel="noopener noreferrer" style="color:var(--brand)">antinpharma.vn ↗</a> · <a href="${esc(THUOCRE_URL)}" target="_blank" rel="noopener noreferrer" style="color:#0b6e66">thuocre.vn ↗</a></strong></div>
    <div class="sync-row"><span>Bảng giá thuocre.vn (CopyofLan cột I)</span><strong>${Object.keys(state.thuocrePrices || {}).length ? `${Object.keys(state.thuocrePrices).length} mã · ${esc(formatDateTime(state.thuocrePricesUpdatedAt))}${state.thuocreLotsMeta?.skuCount ? ` · ${state.thuocreLotsMeta.skuCount} mã có lô/date` : ''}` : 'Chưa đồng bộ'}</strong></div>
    <div class="sync-row"><span>Đồng bộ Sheet gần nhất</span><strong>${esc(s?.checkedAt ? formatDateTime(s.checkedAt) : 'Chưa đọc được')}</strong></div>
    <div class="sync-row"><span>Nhãn nguồn Data sàn</span><strong>${esc(s?.sourceLabel || 'Không rõ')}</strong></div>
    <div class="sync-row"><span>Bảng giá riêng tư (Worker)</span><strong>${esc(formatDateTime(state.pricesUpdatedAt))}</strong></div>
    <div class="sync-row"><span>Lớp ghi đè Seller Center</span><strong>v${state.overlayVersion} · ${esc(formatDateTime(state.overlayUpdatedAt))}</strong></div>
    <div class="sync-row"><span>Kho MISA AMIS</span><strong>${(state.misaLoaded || state.misaStocksLoaded) ? `${(state.misaLoaded ? state.misaItems.length : state.misaTotal).toLocaleString('vi-VN')} mã · ${esc(state.misaUpdatedAt || 'Đã đồng bộ')}` : 'Đang tải…'}</strong></div>
    <div class="sync-row"><span>Tồn Thuocsi Miền Nam (BD)</span><strong>${Object.keys(state.bdStocks).length ? `${Object.keys(state.bdStocks).length} mã · ${esc(formatDateTime(state.bdStocksUpdatedAt))}` : 'Chưa đồng bộ'}</strong></div>
    <div class="sync-row"><span>Quy tắc 2 kho</span><strong>Kho Đà Nẵng = MISA − BD · Tổng &lt; ${state.minTotalStock} ⇒ Hết hàng</strong></div>
    <div class="sync-row"><span>Ghi tự động vào Drive Data sàn</span><strong>${state.sheetSync?.configured ? '● Đã kết nối realtime' : '○ Chưa nối Apps Script (vào Cài đặt)'}</strong></div>
  `;
}

// ============================================================
// VIEW 2: PRODUCT LIST
// ============================================================
function thumbMarkup(p) {
  const src = resolveImgUrl(p.imageThumb || p.image);
  if (!src) return '<div class="prod-thumb">Ảnh</div>';
  return `<div class="prod-thumb"><img src="${esc(src)}" alt="" width="44" height="44" loading="lazy" decoding="async" fetchpriority="low"></div>`;
}

function sourceBadge(p) {
  if (p.source === 'custom') return '<span class="pill pill-blue">Tự thêm</span>';
  if (p.source === 'override') return '<span class="pill pill-brand">Ghi đè</span>';
  return '<span class="pill pill-slate">Theo Sheet</span>';
}

function sheetSyncBadge(p) {
  const st = p.sheetSync;
  if (p.source === 'custom') {
    if (st?.status === 'synced') {
      const tip = `Đã đồng bộ Google Drive Data sàn${st.dataSanRow ? ` (dòng #${st.dataSanRow})` : ''}${st.backupRow ? ` & Backup 1 (#${st.backupRow})` : ''} lúc ${formatDateTime(st.syncedAt)}`;
      return `<span class="sheet-sync-chip" title="${esc(tip)}">☁ Đã lên Data sàn</span>`;
    }
    if (st?.status === 'error') {
      return `<button type="button" class="sheet-sync-chip is-error" data-push-sheet-id="${esc(p.productId)}" title="${esc(st.error || 'Lỗi ghi Data sàn — bấm thử lại')}">⚠ Thử lại Data sàn</button>`;
    }
    return `<button type="button" class="sheet-sync-chip is-pending" data-push-sheet-id="${esc(p.productId)}" title="Bấm để ghi đầy đủ sản phẩm này vào Google Drive Data sàn">⏳ Chờ lên Data sàn</button>`;
  }
  if (st?.status === 'synced') {
    const tip = `Đã ghi đè lên Data sàn${st.dataSanRow ? ` (dòng #${st.dataSanRow})` : ''} lúc ${formatDateTime(st.syncedAt)}`;
    return `<span class="sheet-sync-chip" title="${esc(tip)}">☁ Đã ghi Data sàn</span>`;
  }
  return '';
}

function priceSourceBadgeHtml(p) {
  if (p.priceSourceKind === 'drive_daily') {
    return `<div class="price-source-row">
      <span class="price-src-badge price-src-drive" title="Giá tự động đồng bộ hằng ngày từ Google Drive Data sàn">🤖 Drive Daily</span>
    </div>`;
  }
  const badge = p.priceSourceKind === 'manual_drive'
    ? `<span class="price-src-badge price-src-manual-drive" title="Giá tự chỉnh tay và đã đồng bộ lên Drive (TuThem_GhiDe) lúc ${esc(formatDateTime(p.priceSyncedAt))}">✍️ Tự chỉnh · Drive</span>`
    : `<span class="price-src-badge price-src-manual" title="Giá tự chỉnh tay trên website (khóa khỏi Drive Daily)${p.priceUpdatedAt ? ` · sửa lúc ${esc(formatDateTime(p.priceUpdatedAt))}` : ''}">✍️ Tự chỉnh</span>`;
  const alertChip = p.drivePriceChangedAfterEdit
    ? `<span class="price-src-badge price-src-alert" title="Drive Daily vừa đổi giá từ ${esc(p.sheetPriceAtEdit)} → ${esc(p.sheetPrice)}">🔔 Drive mới đổi</span>`
    : '';
  const revertBtn = p.inSheet
    ? `<button type="button" class="price-revert-btn" data-use-drive-price="${esc(p.productId)}" title="Bỏ giá tự chỉnh, quay về lấy tự động theo Drive Daily (${esc(p.sheetPrice || 'Liên hệ')})">↺ Theo Drive</button>`
    : '';
  const diffHint = p.inSheet && p.sheetPrice && p.sheetPrice !== p.resolvedPrice
    ? `<span class="sheet-ref-hint">Drive Daily: ${esc(p.sheetPrice)}</span>`
    : '';
  return `<div class="price-source-row">${badge}${alertChip}${revertBtn}</div>${diffHint}`;
}

function statusBadge(p) {
  if (p.sellState === 'hidden') return '<span class="pill pill-slate">Ngưng bán (Ẩn)</span>';
  if (p.sellState === 'out_of_stock') return '<span class="pill pill-amber">Hết hàng (&lt;10)</span>';
  return '<span class="pill pill-green">Còn hàng</span>';
}

function isMissingInfo(p) {
  return !p.image || !p.active || p.active === 'Đang cập nhật' || !p.indication || p.indication === 'Đang cập nhật';
}

function matchesBaseFilters(p) {
  if (state.category !== 'all' && p.category !== state.category) return false;
  if (state.source === 'price_manual' && p.priceMode !== 'manual') return false;
  if (state.source === 'price_drive' && p.priceMode !== 'auto') return false;
  if (state.source === 'price_diff' && !(p.inSheet && p.priceMode === 'manual' && p.sheetPrice && p.sheetPrice !== p.resolvedPrice)) return false;
  if (state.source === 'custom' && p.source !== 'custom') return false;
  if (state.search) {
    const q = stripAccents(state.search);
    if (!p.haystack.includes(q)) return false;
  }
  return true;
}

function matchesStatusTab(p, tab) {
  if (tab === 'all') return true;
  if (tab === 'in_stock') return p.sellState === 'in_stock';
  if (tab === 'out_of_stock') return p.sellState === 'out_of_stock';
  if (tab === 'hidden') return p.sellState === 'hidden';
  if (tab === 'price_manual') return p.priceMode === 'manual';
  if (tab === 'price_drive') return p.priceMode === 'auto';
  if (tab === 'no_price') return p.visible && p.resolvedPrice === 'Liên hệ';
  if (tab === 'missing_info') return isMissingInfo(p);
  if (tab === 'managed') return p.source !== 'sheet';
  return true;
}

function renderProductList() {
  const baseMatched = state.products.filter(matchesBaseFilters);
  const tabDefs = [
    ['all', 'Tất cả'],
    ['in_stock', 'Còn hàng'],
    ['out_of_stock', 'Hết hàng (<10)'],
    ['hidden', 'Ngưng bán (Ẩn)'],
    ['price_manual', '✍️ Giá tự chỉnh'],
    ['price_drive', '🤖 Giá Drive Daily'],
    ['no_price', 'Thiếu giá (Liên hệ)'],
    ['missing_info', 'Thiếu ảnh / mô tả'],
    ['managed', 'Tự thêm & Ghi đè'],
    ['misa', 'Kho MISA'],
  ];

  const misaSearchMatched = state.misaLoaded ? getMisaSearchMatched() : [];
  $('productStatusTabs').innerHTML = tabDefs.map(([id, label]) => {
    const isMisa = id === 'misa';
    const count = isMisa
      ? (state.misaLoaded ? misaSearchMatched.length : (state.misaLoading ? '…' : state.misaTotal))
      : baseMatched.filter(p => matchesStatusTab(p, id)).length;
    return `<button type="button" role="tab" class="status-tab ${isMisa ? 'status-tab-misa' : ''} ${state.statusTab === id ? 'active' : ''}" data-status-tab="${id}" aria-selected="${state.statusTab === id}">
      <span>${esc(label)}</span><span class="tab-count">${count}</span>
    </button>`;
  }).join('');

  const isMisaTab = state.statusTab === 'misa';
  $('misaSubbar').hidden = !isMisaTab;
  $('filterCategory').disabled = isMisaTab;
  $('filterSource').disabled = isMisaTab;

  const pendingCustom = state.products.filter(p => p.source === 'custom' && p.sheetSync?.status !== 'synced');
  const pendingBanner = $('pendingSheetSyncBanner');
  if (pendingBanner) {
    pendingBanner.hidden = isMisaTab || pendingCustom.length === 0;
    if (!pendingBanner.hidden) {
      $('pendingSheetSyncTitle').textContent = `Có ${pendingCustom.length} sản phẩm tự thêm tay chưa đồng bộ vào Google Drive Data sàn`;
      $('pendingSheetSyncDesc').textContent = state.sheetSync?.configured
        ? 'Bấm nút bên phải để ghi đầy đủ cột A–J vào Google Sheet Data sàn và Backup 1.'
        : 'Hãy cấu hình URL Apps Script (1 phút) trong Cài đặt & Đồng bộ để tự động ghi vào Data sàn mỗi lần thêm sản phẩm.';
    }
  }

  if (isMisaTab) {
    if (!state.misaLoaded && !state.misaLoading) void loadMisaInventory({refresh: false, silent: false});
    renderMisaTable(misaSearchMatched);
    return;
  }

  $('productTableHead').innerHTML = `<tr>
    <th class="col-check"><input id="selectAllRows" type="checkbox" aria-label="Chọn tất cả trang này"></th>
    <th class="col-stt">STT</th>
    <th class="col-product">Tên sản phẩm - Quy cách</th>
    <th class="col-category">Danh mục &amp; Nhóm</th>
    <th class="col-price">Giá bán &amp; Nguồn giá</th>
    <th class="col-stock">Tồn 2 kho (Đà Nẵng · Bình Dương)</th>
    <th class="col-status">Hiển thị &amp; Tồn kho</th>
    <th class="col-actions">Hành động</th>
  </tr>`;

  const filtered = baseMatched.filter(p => matchesStatusTab(p, state.statusTab));
  const totalPages = Math.max(1, Math.ceil(filtered.length / state.pageSize));
  if (state.page > totalPages) state.page = totalPages;
  const start = (state.page - 1) * state.pageSize;
  const pageItems = filtered.slice(start, start + state.pageSize);

  const tbody = $('productTableBody');
  if (!pageItems.length) {
    tbody.innerHTML = '<tr><td colspan="8"><div class="empty-state"><strong>Không tìm thấy sản phẩm phù hợp</strong>Thử đổi từ khóa tìm kiếm hoặc chuyển sang tab trạng thái khác.</div></td></tr>';
  } else {
    tbody.innerHTML = pageItems.map((p, idx) => {
      const checked = state.selectedIds.has(p.productId);
      const isEditingPrice = state.inlinePriceId === p.productId;
      const priceCellHtml = isEditingPrice
        ? `<div class="price-inline-edit">
             <input type="text" data-inline-price-input="${esc(p.productId)}" value="${esc(p.resolvedPrice === 'Liên hệ' ? '' : p.resolvedPrice.replace(/[.đ\s]/g, ''))}" placeholder="VNĐ hoặc trống">
             <button type="button" class="btn btn-primary btn-sm" data-save-inline-price="${esc(p.productId)}">Lưu</button>
             <button type="button" class="btn btn-ghost btn-sm" data-cancel-inline-price>✕</button>
           </div>`
        : `<div class="price-cell">
             <button type="button" class="price-btn ${p.resolvedPrice === 'Liên hệ' ? 'is-contact' : ''}" data-edit-inline-price="${esc(p.productId)}" title="Bấm để tự chỉnh giá bán">
               <span>${esc(p.resolvedPrice)}</span>
               <span style="font-size:11px;opacity:.6">✎</span>
             </button>
             ${priceSourceBadgeHtml(p)}
             ${state.thuocrePrices?.[p.productId] ? `<div class="muted-sm" style="margin-top:3px">thuocre.vn: <strong style="color:#0b6e66">${esc(state.thuocrePrices[p.productId])}</strong></div>` : ''}
           </div>`;

      const resetTitle = p.source === 'custom' ? 'Xóa vĩnh viễn sản phẩm tự thêm' : 'Khôi phục hoàn toàn về dữ liệu & giá Drive Daily';
      return `<tr data-row-id="${esc(p.productId)}">
        <td class="col-check"><input type="checkbox" data-row-check="${esc(p.productId)}" ${checked ? 'checked' : ''} aria-label="Chọn ${esc(p.name)}"></td>
        <td class="col-stt">${start + idx + 1}</td>
        <td class="col-product">
          <div class="prod-cell">
            ${thumbMarkup(p)}
            <div class="prod-info">
              <button type="button" class="prod-title" data-edit-id="${esc(p.productId)}">${esc(p.name)}</button>
              <div class="prod-meta">
                <button type="button" class="id-chip" data-copy-id="${esc(p.productId)}" title="Bấm để sao chép ID">ID: ${esc(p.productId)}</button>
                ${sourceBadge(p)}
                ${sheetSyncBadge(p)}
                ${p.brand ? `<span>${esc(p.brand)}</span>` : ''}
                ${p.spec ? `<span>· ${esc(p.spec)}</span>` : ''}
              </div>
            </div>
          </div>
        </td>
        <td class="col-category">
          <span class="cat-tag">${esc(p.category || 'Khác')}</span>
          <span class="group-sub">${esc(p.groupLabel)}</span>
        </td>
        <td class="col-price">${priceCellHtml}</td>
        <td class="col-stock">${stockComboHtml(p)}</td>
        <td class="col-status">
          <div class="vis-cell">
            ${statusBadge(p)}
            <select class="vis-select ${!p.visible ? 'is-hidden' : ''}" data-quick-visibility="${esc(p.productId)}" aria-label="Bật hoặc ẩn hiển thị ${esc(p.name)}">
              <option value="visible" ${p.visible ? 'selected' : ''}>Hiển thị web</option>
              <option value="hidden" ${!p.visible ? 'selected' : ''}>Ngưng bán (Ẩn)</option>
            </select>
          </div>
        </td>
        <td class="col-actions">
          <div class="row-actions">
            <button type="button" class="btn-edit-pill" data-edit-id="${esc(p.productId)}" title="Chỉnh sửa giá bán hoặc thông tin sản phẩm">✎ Chỉnh / Ghi đè</button>
            <button type="button" class="icon-action" data-push-sheet-id="${esc(p.productId)}" title="Ghi / Ghi đè đầy đủ sản phẩm này vào Google Drive Data sàn">☁</button>
            ${p.source !== 'sheet'
              ? `<button type="button" class="icon-action danger" data-reset-id="${esc(p.productId)}" title="${resetTitle}">${p.source === 'custom' ? '🗑' : '↺'}</button>`
              : ''}
          </div>
        </td>
      </tr>`;
    }).join('');
  }

  $('productTableSummary').textContent = filtered.length
    ? `Hiển thị ${start + 1}–${Math.min(start + pageItems.length, filtered.length)} trong ${filtered.length} sản phẩm`
    : '0 sản phẩm';
  $('productPageIndicator').textContent = `${state.page} / ${totalPages}`;
  $('prevProductPage').disabled = state.page <= 1;
  $('nextProductPage').disabled = state.page >= totalPages;

  const pageIds = pageItems.map(p => p.productId);
  const allChecked = pageIds.length > 0 && pageIds.every(id => state.selectedIds.has(id));
  const someChecked = pageIds.some(id => state.selectedIds.has(id));
  const selectAllEl = $('selectAllRows');
  if (selectAllEl) {
    selectAllEl.checked = allChecked;
    selectAllEl.indeterminate = someChecked && !allChecked;
  }
  updateBulkBar();

  if (state.inlinePriceId) {
    const inp = tbody.querySelector(`[data-inline-price-input="${CSS.escape(state.inlinePriceId)}"]`);
    if (inp) { inp.focus(); inp.select(); }
  }
}

function getMisaSearchMatched() {
  const q = state.search ? stripAccents(state.search) : '';
  return state.misaItems.filter(item => {
    if (state.misaWarehouse !== 'all' && !(item.warehouses || []).includes(state.misaWarehouse)) return false;
    if (q && !item.haystack.includes(q)) return false;
    return true;
  });
}

function matchesMisaSubFilter(item, subFilter) {
  if (subFilter === 'in_stock') return item.stock > 0;
  if (subFilter === 'zero') return item.stock <= 0;
  if (subFilter === 'not_on_web') return !state.productMap.has(String(item.code));
  if (subFilter === 'on_web') return state.productMap.has(String(item.code));
  return true;
}

function renderMisaTable(baseMisa) {
  $('productTableHead').innerHTML = `<tr>
    <th class="col-check"><input id="selectAllRows" type="checkbox" aria-label="Chọn tất cả trang này"></th>
    <th class="col-stt">STT</th>
    <th class="col-product">Mã &amp; Tên hàng (Kho MISA)</th>
    <th class="col-price">Tồn kho &amp; Hạn SD</th>
    <th class="col-price">Giá vốn / Bán gần nhất</th>
    <th class="col-status">Trạng thái trên web</th>
    <th class="col-actions" style="width:170px">Thao tác</th>
  </tr>`;

  const pills = [
    ['all', 'Tất cả kho MISA'],
    ['in_stock', 'Còn tồn > 0'],
    ['not_on_web', 'Chưa lên web'],
    ['on_web', 'Đã có trên web'],
    ['zero', 'Hết tồn (= 0)'],
  ];
  $('misaFilterPills').innerHTML = pills.map(([id, label]) => {
    const cnt = baseMisa.filter(item => matchesMisaSubFilter(item, id)).length;
    return `<button type="button" class="misa-pill ${state.misaFilter === id ? 'active' : ''}" data-misa-filter="${id}">
      <span>${esc(label)}</span><b>(${cnt.toLocaleString('vi-VN')})</b>
    </button>`;
  }).join('');

  $('misaUpdatedMeta').textContent = state.misaUpdatedAt
    ? `Đồng bộ MISA: ${state.misaUpdatedAt}`
    : (state.misaLoading ? 'Đang tải kho MISA…' : '');

  const tbody = $('productTableBody');
  if (state.misaLoading && !state.misaLoaded) {
    tbody.innerHTML = '<tr><td colspan="7"><div class="empty-state"><strong>Đang tải toàn bộ danh mục kho MISA…</strong>Vui lòng đợi 1–2 giây để đồng bộ từ Google Sheet MISA AMIS.</div></td></tr>';
    $('productTableSummary').textContent = 'Đang tải…';
    updateBulkBar();
    return;
  }
  if (state.misaError && !state.misaItems.length) {
    tbody.innerHTML = `<tr><td colspan="7"><div class="empty-state"><strong>Chưa tải được danh mục kho MISA</strong>${esc(state.misaError)}</div></td></tr>`;
    $('productTableSummary').textContent = '0 sản phẩm';
    updateBulkBar();
    return;
  }

  const filtered = baseMisa.filter(item => matchesMisaSubFilter(item, state.misaFilter));
  const totalPages = Math.max(1, Math.ceil(filtered.length / state.pageSize));
  if (state.page > totalPages) state.page = totalPages;
  const start = (state.page - 1) * state.pageSize;
  const pageItems = filtered.slice(start, start + state.pageSize);

  if (!pageItems.length) {
    tbody.innerHTML = '<tr><td colspan="7"><div class="empty-state"><strong>Không có sản phẩm MISA nào khớp bộ lọc</strong>Thử đổi từ khóa hoặc chọn lại bộ lọc kho MISA.</div></td></tr>';
  } else {
    tbody.innerHTML = pageItems.map((item, idx) => {
      const code = String(item.code);
      const onWeb = state.productMap.get(code);
      const checked = state.selectedMisaCodes.has(code);
      const imgUrl = onWeb ? resolveImgUrl(onWeb.imageThumb || onWeb.image) : '';
      const whTags = (item.warehouses || []).map(w => `<span class="misa-wh-tag">${esc(w)}</span>`).join('');
      const costText = item.costPrice > 0 ? `${item.costPrice.toLocaleString('vi-VN')}đ` : (item.basePrice > 0 ? `${item.basePrice.toLocaleString('vi-VN')}đ` : '—');
      const sellText = item.lastSellPrice > 0 ? `${item.lastSellPrice.toLocaleString('vi-VN')}đ` : '—';
      const webColHtml = onWeb
        ? `${statusBadge(onWeb)}<div class="misa-submeta">Web: <strong>${esc(onWeb.resolvedPrice)}</strong></div>`
        : '<span class="pill pill-slate">Chưa đăng bán</span>';
      const actionHtml = !onWeb
        ? `<button type="button" class="btn btn-primary btn-sm" data-misa-publish="${esc(code)}">+ Đăng web &amp; Data sàn</button>`
        : `<button type="button" class="btn-edit-pill" data-edit-id="${esc(code)}">✎ Chỉnh giá / TT</button>`;
      return `<tr>
        <td class="col-check"><input type="checkbox" data-misa-check="${esc(code)}" ${checked ? 'checked' : ''} aria-label="Chọn ${esc(item.name)}"></td>
        <td class="col-stt">${start + idx + 1}</td>
        <td class="col-product">
          <div class="prod-cell">
            <div class="prod-thumb">${imgUrl ? `<img src="${esc(imgUrl)}" alt="" loading="lazy">` : 'MISA'}</div>
            <div class="prod-info">
              <strong style="display:block;color:var(--text);line-height:1.35">${esc(item.name)}</strong>
              <div class="prod-meta">
                <button type="button" class="id-chip" data-copy-id="${esc(code)}" title="Bấm để sao chép mã">Mã: ${esc(code)}</button>
                ${item.unit ? `<span>${esc(item.unit)}</span>` : ''}
                ${whTags}
              </div>
            </div>
          </div>
        </td>
        <td class="col-price">
          <div class="misa-stock-val ${item.stock > 0 ? '' : 'is-zero'}">${item.stock.toLocaleString('vi-VN')} ${esc(item.unit || '')}</div>
          <div class="stock-split-chips" style="margin-top:3px">
            <span class="stock-chip stock-chip-dn ${getStockInfo(code).daNang === 0 ? 'is-zero' : ''}">Đà Nẵng: <b>${getStockInfo(code).daNang.toLocaleString('vi-VN')}</b></span>
            <span class="stock-chip stock-chip-bd ${getStockInfo(code).bd === 0 ? 'is-zero' : ''}">Bình Dương: <b>${getStockInfo(code).bd.toLocaleString('vi-VN')}</b></span>
          </div>
          <div class="misa-submeta">${item.nearestExpiry ? `HSD: ${esc(item.nearestExpiry)}` : 'Chưa có HSD'}${item.sold30d > 0 ? ` · Xuất 30N: ${item.sold30d.toLocaleString('vi-VN')}` : ''}</div>
        </td>
        <td class="col-price">
          <div class="misa-price-stack">
            <span>Vốn: <strong>${esc(costText)}</strong></span>
            <span>Bán gần nhất: <strong>${esc(sellText)}</strong></span>
          </div>
        </td>
        <td class="col-status">${webColHtml}</td>
        <td class="col-actions">
          <div class="row-actions">${actionHtml}</div>
        </td>
      </tr>`;
    }).join('');
  }

  $('productTableSummary').textContent = filtered.length
    ? `Hiển thị ${start + 1}–${Math.min(start + pageItems.length, filtered.length)} trong ${filtered.length.toLocaleString('vi-VN')} sản phẩm kho MISA`
    : '0 sản phẩm';
  $('productPageIndicator').textContent = `${state.page} / ${totalPages}`;
  $('prevProductPage').disabled = state.page <= 1;
  $('nextProductPage').disabled = state.page >= totalPages;

  const pageCodes = pageItems.map(i => String(i.code));
  const allChecked = pageCodes.length > 0 && pageCodes.every(c => state.selectedMisaCodes.has(c));
  const someChecked = pageCodes.some(c => state.selectedMisaCodes.has(c));
  const selectAllEl = $('selectAllRows');
  if (selectAllEl) {
    selectAllEl.checked = allChecked;
    selectAllEl.indeterminate = someChecked && !allChecked;
  }
  updateBulkBar();
}

function updateBulkBar() {
  const isMisa = state.statusTab === 'misa';
  const n = isMisa ? state.selectedMisaCodes.size : state.selectedIds.size;
  $('selectedCountBadge').hidden = n === 0;
  $('bulkActionButtons').hidden = isMisa || n === 0;
  $('bulkMisaButtons').hidden = !isMisa || n === 0;
  $('selectedCountBadge').textContent = isMisa ? `Đã chọn ${n} mã MISA` : `Đã chọn ${n} sản phẩm`;
}

async function saveQuickVisibility(productId, visible) {
  const p = state.productMap.get(productId);
  if (!p) return;
  const st = getStockInfo(productId);
  const payload = {
    productId,
    mode: p.inSheet ? 'override' : 'custom',
    visible: Boolean(visible),
  };
  if (!p.inSheet) {
    payload.name = p.name;
    payload.availability = st.ruleState;
    payload.warehouses = {
      dn: st.inStockByRule && st.daNang > 0 ? 'in_stock' : 'out_of_stock',
      bd: st.inStockByRule && st.bd > 0 ? 'in_stock' : 'out_of_stock',
    };
  }
  try {
    const res = await apiPost('/seller/product/save', payload);
    state.overrides[productId] = res.item;
    state.overlayVersion = res.overlayVersion;
    state.overlayUpdatedAt = res.overlayUpdatedAt;
    rebuildProducts();
    renderProductList();
    toast(`Đã đổi "${p.name}" → ${visible ? 'Hiển thị trên web (tồn kho tự động 2 kho)' : 'Ngưng bán (Đã ẩn)'}.`);
  } catch (err) {
    toast(err.message, 'err');
    renderProductList();
  }
}

async function revertProductPriceToDrive(productId) {
  const p = state.productMap.get(productId);
  if (!p || !p.inSheet) return;
  if (!confirm(`Bỏ giá tự chỉnh của "${p.name}" và quay về dùng giá tự động theo Drive Daily (${p.sheetPrice || 'Liên hệ'})?`)) return;
  try {
    const res = await apiPost('/seller/product/save', {
      productId,
      mode: 'override',
      priceMode: 'auto',
      price: '',
    });
    state.overrides[productId] = res.item;
    state.overlayVersion = res.overlayVersion;
    state.overlayUpdatedAt = res.overlayUpdatedAt;
    rebuildProducts();
    renderCurrentView();
    toast(`🤖 Đã chuyển "${p.name}" về dùng giá Drive Daily (${p.sheetPrice || 'Liên hệ'}).`);
  } catch (err) {
    toast(err.message, 'err');
  }
}

async function saveInlinePrice(productId, rawValue) {
  const p = state.productMap.get(productId);
  if (!p) return;
  const trimmed = String(rawValue ?? '').trim();
  const payload = {
    productId,
    mode: p.inSheet ? 'override' : 'custom',
    priceMode: 'manual',
    price: trimmed || 'Liên hệ',
  };
  if (!p.inSheet) payload.name = p.name;
  try {
    const res = await apiPost('/seller/product/save', payload);
    state.overrides[productId] = res.item;
    state.overlayVersion = res.overlayVersion;
    state.overlayUpdatedAt = res.overlayUpdatedAt;
    state.inlinePriceId = null;
    rebuildProducts();
    renderProductList();
    toast(`Đã cập nhật giá "${p.name}" → ${res.item.price}.`);
  } catch (err) {
    toast(err.message, 'err');
  }
}

async function resetProductOverride(productId) {
  const p = state.productMap.get(productId);
  if (!p) return;
  const isCustom = !p.inSheet;
  const ok = confirm(isCustom
    ? `Bạn chắc chắn muốn XÓA VĨNH VIỄN sản phẩm tự thêm "${p.name}" (ID: ${productId}) khỏi website?`
    : `Khôi phục "${p.name}" (ID: ${productId}) về dữ liệu & giá tự động của Google Sheet?`);
  if (!ok) return;
  try {
    const res = await apiPost('/seller/product/reset', {productId});
    delete state.overrides[productId];
    state.selectedIds.delete(productId);
    state.overlayVersion = res.overlayVersion;
    state.overlayUpdatedAt = res.overlayUpdatedAt;
    rebuildProducts();
    if (state.view === 'editor') setView('products');
    else renderCurrentView();
    toast(isCustom ? `Đã xóa sản phẩm "${p.name}".` : `Đã khôi phục "${p.name}" theo Google Sheet.`);
  } catch (err) {
    toast(err.message, 'err');
  }
}

// ============================================================
// VIEW 3: PRODUCT EDITOR
// ============================================================
function generateNextCustomId() {
  let maxNum = 1000;
  for (const id of state.productMap.keys()) {
    const m = /^AT(\d+)$/i.exec(id);
    if (m) maxNum = Math.max(maxNum, Number(m[1]));
  }
  return `AT${maxNum + 1}`;
}

function updateImagePreview(url) {
  const resolved = resolveImgUrl(url);
  const frame = $('imagePreviewFrame');
  if (resolved) {
    frame.innerHTML = `<img src="${esc(resolved)}" alt="Ảnh sản phẩm">`;
    $('clearImageBtn').hidden = false;
  } else {
    frame.innerHTML = '<span class="image-empty">Chưa có ảnh</span>';
    $('clearImageBtn').hidden = true;
  }
}

function renderEditorStockSummary(productId) {
  const box = $('editorStockSummary');
  if (!box) return;
  const id = String(productId || '').trim();
  if (!id) {
    box.innerHTML = '<div class="muted-sm">Nhập mã sản phẩm để tự động đối chiếu tồn Kho Bình Dương &amp; Kho Đà Nẵng (tổng &lt; 10 ⇒ Hết hàng).</div>';
    return;
  }
  const st = getStockInfo(id);
  const loaded = state.misaLoaded || st.hasBd;
  if (!loaded) {
    box.innerHTML = '<div class="muted-sm">Đang tải dữ liệu tồn kho MISA &amp; Bình Dương…</div>';
    return;
  }
  const low = !st.inStockByRule;
  box.innerHTML = `
    <div class="stock-total-row">
      <strong style="font-size:15px">Tổng 2 kho: ${st.total.toLocaleString('vi-VN')}</strong>
      <span class="stock-rule-tag ${low ? 'is-low' : ''}">${low ? `< ${st.threshold} ⇒ Hết hàng` : `≥ ${st.threshold} ⇒ Còn hàng`}</span>
    </div>
    <div class="stock-split-chips">
      <span class="stock-chip stock-chip-dn ${st.daNang === 0 ? 'is-zero' : ''}">Kho Đà Nẵng: <b>${st.daNang.toLocaleString('vi-VN')}</b></span>
      <span class="stock-chip stock-chip-bd ${st.bd === 0 ? 'is-zero' : ''}">Kho Bình Dương: <b>${st.bd.toLocaleString('vi-VN')}</b></span>
    </div>
    <small class="field-hint">Tồn MISA gốc: ${st.misa.toLocaleString('vi-VN')} · Tự động tính theo Kho Bình Dương &amp; Kho Đà Nẵng, không ghi đè thủ công.</small>
  `;
}

function updatePricePreview() {
  const priceMode = document.querySelector('input[name="priceSourceMode"]:checked')?.value || 'manual';
  const isSheet = $('editMode').value === 'override';
  if (isSheet && priceMode === 'auto') {
    $('fPrice').disabled = true;
    $('fContactPrice').disabled = true;
    const webProd = state.productMap.get($('fProductId').value.trim());
    $('pricePreview').textContent = `🤖 Dùng giá Drive Daily: ${webProd?.sheetPrice || 'Liên hệ'}`;
    return;
  }
  $('fContactPrice').disabled = false;
  if ($('fContactPrice').checked) {
    $('fPrice').disabled = true;
    $('pricePreview').textContent = '✍️ Giá tự chỉnh: Liên hệ';
    return;
  }
  $('fPrice').disabled = false;
  $('pricePreview').textContent = parsePricePreview($('fPrice').value);
}

function updateEditorSaveLabel() {
  const syncChecked = $('fSyncToSheet')?.checked;
  const isSheet = $('editMode').value === 'override';
  const priceMode = document.querySelector('input[name="priceSourceMode"]:checked')?.value || 'manual';
  if (syncChecked) {
    $('editorSaveBtn').textContent = isSheet ? '☁ Lưu & Ghi lên Data sàn' : '☁ Lưu & Ghi vào Data sàn';
  } else if (isSheet) {
    $('editorSaveBtn').textContent = priceMode === 'auto' ? '✓ Lưu (Dùng giá Drive Daily)' : '✓ Lưu giá tự chỉnh (trên web)';
  } else {
    $('editorSaveBtn').textContent = '✓ Lưu & Đăng bán';
  }
}

function applyPriceSourceModeUi() {
  const isSheet = $('editMode').value === 'override';
  const priceMode = document.querySelector('input[name="priceSourceMode"]:checked')?.value || 'manual';
  if (isSheet && priceMode === 'auto') {
    const webProd = state.productMap.get($('fProductId').value.trim());
    const sp = webProd?.sheetPrice || 'Liên hệ';
    $('fContactPrice').checked = sp === 'Liên hệ';
    $('fPrice').value = sp === 'Liên hệ' ? '' : String(sp).replace(/[.đ\s]/g, '');
  }
  updatePricePreview();
  updateEditorSaveLabel();
}

function openProductEditor(product = null, {fromPool = false, draft = null} = {}) {
  $('editorError').hidden = true;
  $('imageUploadStatus').textContent = '';

  const isExistingOnWeb = product && state.productMap.has(String(product.productId));
  const webProd = isExistingOnWeb ? state.productMap.get(String(product.productId)) : null;
  const mode = webProd ? (webProd.inSheet ? 'override' : 'custom') : (draft?.mode || 'custom');

  $('editMode').value = mode;
  $('editDraftId').value = draft?.draftId || '';

  const data = webProd || product || draft || {};
  $('fProductId').value = data.productId || '';
  $('fProductId').readOnly = Boolean(webProd);
  $('generateIdBtn').hidden = Boolean(webProd);
  $('fSkuCode').value = data.skuCode || '';
  $('fName').value = data.name || '';
  $('fBrand').value = data.brand || '';
  $('fCategory').value = CATEGORIES.includes(data.category) ? data.category : (data.category || CATEGORIES[0]);
  $('fSpec').value = data.spec || data.unit || '';
  $('fRegNumber').value = data.regNumber || '';
  $('fOrigin').value = data.origin || '';
  $('fImageUrl').value = data.image || '';
  updateImagePreview(data.image || '');

  // Visibility (stock is ALWAYS calculated automatically from Kho Bình Dương & Kho Đà Nẵng)
  const isHidden = webProd ? !webProd.visible : (draft ? draft.visible === false : false);
  document.querySelectorAll('input[name="sellVisibility"]').forEach(r => {
    r.checked = r.value === (isHidden ? 'hidden' : 'visible');
  });
  renderEditorStockSummary(data.productId || '');

  // Price & Price Source Mode (Drive Daily vs Manual)
  const isSheetProd = Boolean(webProd?.inSheet);
  $('controlModeAutoCard').hidden = !isSheetProd;
  const startManualPrice = !isSheetProd || webProd.priceMode === 'manual' || fromPool;
  document.querySelectorAll('input[name="priceSourceMode"]').forEach(r => {
    r.checked = r.value === (startManualPrice ? 'manual' : 'auto');
  });
  const rawPrice = webProd
    ? webProd.resolvedPrice
    : (data.sellPrice || data.price || '');
  const isContact = rawPrice === 'Liên hệ';
  $('fContactPrice').checked = isContact;
  $('fPrice').value = isContact ? '' : String(rawPrice).replace(/[.đ\s]/g, '');

  if (isSheetProd) {
    $('driveDailyModeHint').textContent = `Giá Drive Daily hiện tại: ${webProd.sheetPrice || 'Liên hệ'} — tự động cập nhật mỗi ngày lúc 11h17.`;
    $('sheetPriceCompare').hidden = false;
    let cmpText = `Giá Drive Daily hiện tại: ${webProd.sheetPrice || 'Liên hệ'}`;
    if (webProd.priceMode === 'manual') {
      cmpText += webProd.priceSourceKind === 'manual_drive'
        ? ' · Đang dùng: ✍️ Giá tự chỉnh (đã ghi lên Drive)'
        : ' · Đang dùng: ✍️ Giá tự chỉnh (chỉ trên web)';
      if (webProd.drivePriceChangedAfterEdit) {
        cmpText += ` · 🔔 Drive Daily vừa đổi từ ${webProd.sheetPriceAtEdit} → ${webProd.sheetPrice}`;
      }
    } else {
      cmpText += ' · Đang nhận tự động theo Drive Daily';
    }
    $('sheetPriceCompare').textContent = cmpText;
  } else {
    $('sheetPriceCompare').hidden = true;
  }
  updatePricePreview();

  // Drive Data san sync controls
  $('fSyncToSheet').checked = !isSheetProd && state.sheetSync?.autoSyncCustom !== false;
  $('fSyncToSheetLabel').innerHTML = isSheetProd
    ? 'Ghi đè giá tự chỉnh &amp; thông tin sản phẩm này vào Google Drive <strong>Data sàn</strong> (tab <code>TuThem_GhiDe</code>) &amp; <strong>Backup 1</strong> khi lưu'
    : 'Tự động ghi đầy đủ sản phẩm tự thêm vào Google Drive <strong>Data sàn</strong> (tab <code>TuThem_GhiDe</code>) &amp; <strong>Backup 1</strong> (Hoạt chất, Chỉ định, Ảnh) khi lưu';

  const syncChip = $('editorSheetSyncStatus');
  const ss = webProd?.sheetSync;
  syncChip.className = 'sheet-sync-chip';
  if (ss?.status === 'synced') {
    syncChip.textContent = `☁ Đã ghi Data sàn${ss.dataSanRow ? ` (#${ss.dataSanRow})` : ''} · ${formatDateTime(ss.syncedAt)}`;
  } else if (ss?.status === 'error') {
    syncChip.classList.add('is-error');
    syncChip.textContent = `⚠ Lỗi ghi Data sàn: ${ss.error || 'Thử lại'}`;
  } else if (!isSheetProd) {
    syncChip.classList.add('is-pending');
    syncChip.textContent = state.sheetSync?.configured ? 'Tự động ghi vào Data sàn khi lưu' : 'Sẽ đồng bộ sau khi nối Apps Script';
  } else {
    syncChip.textContent = 'Đang có trên Data sàn (tích ô dưới nếu muốn ghi đè vào Drive)';
  }

  $('fNote').value = data.note || '';
  $('fActive').value = data.active || '';
  $('fIndication').value = data.indication || '';

  // Group & departments
  $('fGroup').value = data.group || '';
  const selectedDepts = new Set(Array.isArray(data.departments) ? data.departments : []);
  document.querySelectorAll('#fDepartments input[name="dept"]').forEach(cb => {
    cb.checked = selectedDepts.has(cb.value);
  });

  // Headings & reset button
  if (webProd) {
    $('editorHeading').textContent = `Chỉnh sửa giá & thông tin — #${webProd.productId}`;
    $('editorSubheading').textContent = webProd.inSheet
      ? 'Có thể ghi đè giá bán hoặc dùng tự động theo Drive Daily; tồn kho luôn tự tính theo Kho Bình Dương & Kho Đà Nẵng.'
      : 'Sản phẩm tự thêm qua Seller Center — tự động cập nhật vào Google Drive Data sàn; tồn kho tự tính theo 2 kho.';
    $('editorResetBtn').hidden = webProd.source === 'sheet';
    $('editorResetBtn').textContent = webProd.inSheet ? '↺ Khôi phục hoàn toàn theo Drive' : '🗑 Xóa sản phẩm';
  } else {
    $('editorHeading').textContent = fromPool ? 'Đăng bán sản phẩm từ kho có sẵn' : 'Thêm sản phẩm mới';
    $('editorSubheading').textContent = fromPool
      ? 'Đã tự điền thông tin từ sản phẩm có sẵn. Kiểm tra giá bán rồi bấm Lưu để đăng lên web & cập nhật vào Data sàn.'
      : 'Điền thông tin sản phẩm mới — tự động đăng lên web và ghi đầy đủ vào Google Drive Data sàn.';
    $('editorResetBtn').hidden = true;
  }
  updateEditorSaveLabel();

  setView('editor', {
    customCrumb: ['Trang chủ', 'Sản phẩm', webProd ? `Chỉnh sửa #${webProd.productId}` : 'Thêm sản phẩm'],
  });
  if (fromPool) {
    setTimeout(() => { $('fPrice').focus(); $('fPrice').select(); }, 80);
  }
}

function collectEditorPayload() {
  const productId = $('fProductId').value.trim();
  const mode = $('editMode').value === 'override' ? 'override' : 'custom';
  const visible = (document.querySelector('input[name="sellVisibility"]:checked')?.value || 'visible') !== 'hidden';
  const isSheetProd = mode === 'override';
  const priceSourceMode = document.querySelector('input[name="priceSourceMode"]:checked')?.value || 'manual';
  const priceMode = isSheetProd ? (priceSourceMode === 'manual' ? 'manual' : 'auto') : 'manual';
  const isContact = $('fContactPrice').checked;
  const priceRaw = isContact ? 'Liên hệ' : $('fPrice').value.trim();
  const departments = [...document.querySelectorAll('#fDepartments input[name="dept"]:checked')].map(cb => cb.value);

  // Stock ALWAYS follows Kho Bình Dương (BD) & Kho Đà Nẵng (MISA - BD).
  const st = productId ? getStockInfo(productId) : null;
  const customStockFields = (!isSheetProd && st)
    ? {
        availability: st.ruleState,
        warehouses: {
          dn: st.inStockByRule && st.daNang > 0 ? 'in_stock' : 'out_of_stock',
          bd: st.inStockByRule && st.bd > 0 ? 'in_stock' : 'out_of_stock',
        },
      }
    : {};

  return {
    draftId: $('editDraftId').value || undefined,
    productId,
    mode,
    skuCode: $('fSkuCode').value.trim(),
    name: $('fName').value.trim(),
    brand: $('fBrand').value.trim(),
    category: $('fCategory').value,
    spec: $('fSpec').value.trim(),
    regNumber: $('fRegNumber').value.trim(),
    origin: $('fOrigin').value.trim(),
    image: $('fImageUrl').value.trim(),
    visible,
    stockMode: 'auto',
    ...customStockFields,
    priceMode,
    price: priceMode === 'manual' ? (priceRaw || 'Liên hệ') : '',
    note: $('fNote').value.trim(),
    active: $('fActive').value.trim(),
    indication: $('fIndication').value.trim(),
    group: $('fGroup').value,
    departments,
    syncToSheet: Boolean($('fSyncToSheet').checked),
    overwriteSheet: true,
  };
}

async function compressImageFile(file) {
  const bitmap = await createImageBitmap(file);
  const attempts = [
    {max: 900, quality: 0.84, type: 'image/webp'},
    {max: 800, quality: 0.72, type: 'image/webp'},
    {max: 640, quality: 0.65, type: 'image/webp'},
    {max: 640, quality: 0.72, type: 'image/jpeg'},
  ];
  for (const cfg of attempts) {
    const scale = Math.min(1, cfg.max / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (cfg.type === 'image/jpeg') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
    }
    ctx.drawImage(bitmap, 0, 0, w, h);
    const dataUrl = canvas.toDataURL(cfg.type, cfg.quality);
    const estBytes = Math.ceil((dataUrl.length - dataUrl.indexOf(',') - 1) * 3 / 4);
    if (estBytes <= 340 * 1024) {
      bitmap.close?.();
      return {dataUrl, size: estBytes};
    }
  }
  bitmap.close?.();
  throw new Error('Không nén được ảnh xuống dưới 350 KB. Vui lòng chọn ảnh nhẹ hơn.');
}

// ============================================================
// MODAL: CHỌN SẢN PHẨM CÓ SẴN
// ============================================================
function openCatalogPicker() {
  state.pickerPage = 1;
  state.pickerQuery = '';
  $('pickerSearch').value = '';
  $('clearPickerSearch').hidden = true;
  $('catalogPickerDialog').showModal();
  if (!state.misaLoaded && !state.misaLoading) void loadMisaInventory({refresh: false, silent: true});
  void refreshPickerResults();
  setTimeout(() => $('pickerSearch').focus(), 40);
}

async function refreshPickerResults() {
  const q = state.pickerQuery.trim();
  const qNorm = stripAccents(q);

  if (state.pickerScope !== 'catalog' && state.poolCount > 0) {
    try {
      const res = await apiPost('/seller/pool/search', {
        q,
        page: state.pickerScope === 'pool' ? state.pickerPage : 1,
        pageSize: state.pickerScope === 'pool' ? state.pickerPageSize : 50,
      });
      state.pickerPoolItems = res.items || [];
      state.pickerPoolTotal = res.total || 0;
    } catch {
      state.pickerPoolItems = [];
      state.pickerPoolTotal = 0;
    }
  } else {
    state.pickerPoolItems = [];
    state.pickerPoolTotal = 0;
  }

  let rows = [];
  let total = 0;

  if (state.pickerScope === 'pool') {
    rows = state.pickerPoolItems.map(item => ({...item, _pickSource: 'pool'}));
    total = state.pickerPoolTotal;
  } else if (state.pickerScope === 'misa') {
    const misaMatches = state.misaItems
      .filter(i => !qNorm || i.haystack.includes(qNorm))
      .map(i => ({...misaItemToEditorProduct(i), _pickSource: 'misa', _misaStock: i.stock}));
    total = misaMatches.length;
    const start = (state.pickerPage - 1) * state.pickerPageSize;
    rows = misaMatches.slice(start, start + state.pickerPageSize);
  } else {
    const catMatches = state.products
      .filter(p => !qNorm || p.haystack.includes(qNorm))
      .map(p => ({...p, _pickSource: 'catalog'}));

    if (state.pickerScope === 'catalog') {
      total = catMatches.length;
      const start = (state.pickerPage - 1) * state.pickerPageSize;
      rows = catMatches.slice(start, start + state.pickerPageSize);
    } else {
      const seen = new Set(catMatches.map(p => p.productId));
      const poolOnly = state.pickerPoolItems
        .filter(item => !seen.has(String(item.productId)))
        .map(item => { seen.add(String(item.productId)); return {...item, _pickSource: 'pool'}; });
      const misaOnly = state.misaItems
        .filter(item => !seen.has(String(item.code)) && (!qNorm || item.haystack.includes(qNorm)))
        .map(item => ({...misaItemToEditorProduct(item), _pickSource: 'misa', _misaStock: item.stock}));
      const combined = [...catMatches, ...poolOnly, ...misaOnly];
      total = combined.length;
      const start = (state.pickerPage - 1) * state.pickerPageSize;
      rows = combined.slice(start, start + state.pickerPageSize);
    }
  }

  const tbody = $('pickerTableBody');
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="5"><div class="empty-state"><strong>Không tìm thấy sản phẩm nào</strong>${state.poolCount === 0 ? 'Bạn có thể tìm trong tab Kho MISA hoặc nhập file Excel từ Seller Center Thuocsi ở mục “Nhập từ Thuocsi / Excel”.' : 'Thử từ khóa khác hoặc đóng hộp thoại để tạo mới.'}</div></td></tr>`;
  } else {
    tbody.innerHTML = rows.map(item => {
      const onWeb = state.productMap.get(String(item.productId));
      const imgUrl = resolveImgUrl(item.imageThumb || item.image || onWeb?.imageThumb || onWeb?.image);
      const priceLabel = onWeb ? onWeb.resolvedPrice : (item.sellPrice || item.refPrice || 'Chưa có giá');
      const statusHtml = onWeb
        ? statusBadge(onWeb)
        : item._pickSource === 'misa'
          ? `<span class="pill pill-blue">Kho MISA · Tồn ${Number(item._misaStock || 0).toLocaleString('vi-VN')}</span>`
          : '<span class="pill pill-blue">Kho Thuocsi</span>';
      return `<tr>
        <td>
          <div class="prod-cell">
            <div class="prod-thumb">${imgUrl ? `<img src="${esc(imgUrl)}" alt="" loading="lazy">` : (item._pickSource === 'misa' ? 'MISA' : 'Ảnh')}</div>
            <div class="prod-info">
              <strong style="display:block;color:var(--text)">${esc(item.name)}</strong>
              <div class="prod-meta"><span class="id-chip">ID: ${esc(item.productId)}</span>${item.skuCode ? `<span>${esc(item.skuCode)}</span>` : ''}</div>
            </div>
          </div>
        </td>
        <td>${esc(item.spec || item.unit || '—')}<div class="muted-sm">${esc(item.brand || '')}</div></td>
        <td><strong>${esc(priceLabel)}</strong></td>
        <td>${statusHtml}</td>
        <td class="text-right">
          <button type="button" class="btn btn-primary btn-sm" data-pick-product="${esc(item.productId)}" data-pick-source="${item._pickSource}">CHỌN BÁN</button>
        </td>
      </tr>`;
    }).join('');
  }

  const totalPages = Math.max(1, Math.ceil(total / state.pickerPageSize));
  const startDisp = total ? (state.pickerPage - 1) * state.pickerPageSize + 1 : 0;
  const endDisp = Math.min(state.pickerPage * state.pickerPageSize, total);
  $('pickerSummary').textContent = `Từ ${startDisp} đến ${endDisp} trong ${total} sản phẩm`;
  $('prevPickerPage').disabled = state.pickerPage <= 1;
  $('nextPickerPage').disabled = state.pickerPage >= totalPages;
}

// ============================================================
// VIEW 4: BULK IMPORT (THUOCSI / EXCEL / CSV / JSON)
// ============================================================
const MAPPING_FIELDS = [
  ['productId', 'ID sản phẩm *'],
  ['name', 'Tên sản phẩm *'],
  ['price', 'Giá bán'],
  ['status', 'Trạng thái'],
  ['stock', 'Tồn kho'],
  ['region', 'Vùng bán (Nam/Bắc)'],
  ['brand', 'Hãng / NSX'],
  ['category', 'Danh mục'],
  ['spec', 'Quy cách / ĐVT'],
  ['skuCode', 'Mã SKU'],
  ['active', 'Hoạt chất'],
  ['indication', 'Chỉ định'],
  ['image', 'Link ảnh URL'],
  ['refPrice', 'Giá tham chiếu'],
  ['regNumber', 'Số đăng ký'],
  ['origin', 'Xuất xứ'],
];

function loadImportTable(table, sourceName) {
  if (!table?.rows?.length) {
    toast('File hoặc dữ liệu dán vào không có dòng sản phẩm nào.', 'err');
    return;
  }
  state.importTable = table;
  state.importSourceName = sourceName;
  state.importMapping = detectHeaderMapping(table.headers);
  renderImportMappingControls();
  recomputeImportPreview();
  $('importPreviewSection').hidden = false;
  $('importProgress').hidden = true;
}

function renderImportMappingControls() {
  const headers = state.importTable?.headers || [];
  const optionsHtml = '<option value="">— Bỏ qua —</option>' + headers.map(h => `<option value="${esc(h)}">${esc(h)}</option>`).join('');
  $('mappingGrid').innerHTML = MAPPING_FIELDS.map(([key, label]) => `
    <div class="field">
      <label>${esc(label)}</label>
      <select data-map-field="${key}">${optionsHtml}</select>
    </div>
  `).join('');
  for (const [key] of MAPPING_FIELDS) {
    const sel = $('mappingGrid').querySelector(`[data-map-field="${key}"]`);
    if (sel && state.importMapping[key]) sel.value = state.importMapping[key];
  }
}

function recomputeImportPreview() {
  if (!state.importTable) return;
  const options = {
    onlySouthRegion: $('optOnlySouth').checked,
    priceMultiplier: Number($('optPriceMultiplier').value) === 1000 ? 1000 : 1,
    forceStatus: $('optForceStatus').value,
  };
  const result = normalizeImportRows(state.importTable.rows, state.importMapping, options);
  state.importNormalized = result;

  const newCount = result.items.filter(i => !state.productMap.has(i.productId)).length;
  const existingCount = result.items.length - newCount;

  $('importSourceTitle').textContent = `Xem trước: ${state.importSourceName}`;
  $('importStatsLine').textContent = `${result.items.length} sản phẩm hợp lệ (${newCount} mới, ${existingCount} trùng ID trên web)` +
    (result.filteredOutRegion ? ` · Đã lọc bỏ ${result.filteredOutRegion} dòng miền Bắc/Trung` : '') +
    (result.skippedInvalid ? ` · Bỏ qua ${result.skippedInvalid} dòng thiếu ID/tên` : '');

  const previewRows = result.items.slice(0, 25);
  $('importPreviewBody').innerHTML = previewRows.length
    ? previewRows.map(item => {
        const exists = state.productMap.has(item.productId);
        const stPill = !item.visible
          ? '<span class="pill pill-slate">Ngưng bán (Ẩn)</span>'
          : item.availability === 'out_of_stock'
            ? '<span class="pill pill-amber">Tạm hết hàng</span>'
            : '<span class="pill pill-green">Đang bán</span>';
        return `<tr>
          <td><span class="id-chip">${esc(item.productId)}</span></td>
          <td><strong>${esc(item.name)}</strong>${item.spec ? `<div class="muted-sm">${esc(item.spec)}</div>` : ''}</td>
          <td>${esc(item.brand || '—')}<div class="muted-sm">${esc(item.category || '')}</div></td>
          <td><strong>${esc(item.sellPrice || 'Liên hệ')}</strong></td>
          <td>${stPill}</td>
          <td>${exists ? '<span class="pill pill-brand">Cập nhật</span>' : '<span class="pill pill-blue">Thêm mới</span>'}</td>
        </tr>`;
      }).join('')
    : '<tr><td colspan="6"><div class="empty-state">Không có dòng nào khớp. Hãy mở “Tùy chỉnh ghép cột” để chọn đúng cột ID và Tên sản phẩm.</div></td></tr>';
}

async function runPoolImport() {
  const items = state.importNormalized?.items || [];
  if (!items.length) { toast('Không có sản phẩm hợp lệ để nhập.', 'err'); return; }
  const replace = $('optReplacePool').checked;
  const progress = $('importProgress');
  progress.hidden = false;
  $('importToPoolBtn').disabled = true;
  $('importPublishBtn').disabled = true;
  try {
    const chunkSize = 300;
    let totalImported = 0;
    for (let i = 0; i < items.length; i += chunkSize) {
      const chunk = items.slice(i, i + chunkSize);
      progress.textContent = `Đang nạp Kho tra cứu Thuocsi: ${Math.min(i + chunk.length, items.length)} / ${items.length} sản phẩm…`;
      const res = await apiPost('/seller/pool/import', {items: chunk, replace: replace && i === 0});
      totalImported += res.imported || 0;
      state.poolCount = res.total ?? state.poolCount;
    }
    updateSidebarBadges();
    progress.textContent = `✓ Đã nạp xong ${totalImported} sản phẩm vào Kho tra cứu! Bạn có thể dùng ngay nút “Chọn sản phẩm có sẵn”.`;
    toast(`Đã nạp ${totalImported} sản phẩm vào Kho tra cứu Thuocsi.`);
  } catch (err) {
    progress.textContent = `Lỗi: ${err.message}`;
    toast(err.message, 'err');
  } finally {
    $('importToPoolBtn').disabled = false;
    $('importPublishBtn').disabled = false;
  }
}

async function runLiveBatchPublish() {
  const items = state.importNormalized?.items || [];
  if (!items.length) { toast('Không có sản phẩm hợp lệ để đăng bán.', 'err'); return; }
  const ok = confirm(`Bạn muốn đăng bán / cập nhật ngay ${items.length} sản phẩm lên website antinpharma.vn?`);
  if (!ok) return;

  const lockManual = $('optImportPriceManual').checked;
  const progress = $('importProgress');
  progress.hidden = false;
  $('importToPoolBtn').disabled = true;
  $('importPublishBtn').disabled = true;
  try {
    const chunkSize = 200;
    let done = 0;
    for (let i = 0; i < items.length; i += chunkSize) {
      const chunk = items.slice(i, i + chunkSize).map(raw => {
        const existing = state.productMap.get(raw.productId);
        const mode = existing?.inSheet ? 'override' : 'custom';
        const st = getStockInfo(raw.productId);
        const payload = {
          productId: raw.productId,
          mode,
          visible: raw.visible,
          stockMode: 'auto',
          ...(mode === 'custom' ? {
            availability: st.ruleState,
            warehouses: {
              dn: st.inStockByRule && st.daNang > 0 ? 'in_stock' : 'out_of_stock',
              bd: st.inStockByRule && st.bd > 0 ? 'in_stock' : 'out_of_stock',
            },
          } : {}),
          priceMode: mode === 'custom' || (lockManual && raw.sellPrice) ? 'manual' : 'auto',
          price: raw.sellPrice || (mode === 'custom' ? 'Liên hệ' : ''),
        };
        if (mode === 'custom' || raw.name) payload.name = raw.name;
        if (raw.brand) payload.brand = raw.brand;
        if (raw.category) payload.category = raw.category;
        if (raw.spec) payload.spec = raw.spec;
        if (raw.skuCode) payload.skuCode = raw.skuCode;
        if (raw.active) payload.active = raw.active;
        if (raw.indication) payload.indication = raw.indication;
        if (raw.image) payload.image = raw.image;
        if (raw.regNumber) payload.regNumber = raw.regNumber;
        if (raw.origin) payload.origin = raw.origin;
        return payload;
      });
      progress.textContent = `Đang đăng bán lên antinpharma.vn: ${Math.min(i + chunk.length, items.length)} / ${items.length} sản phẩm…`;
      const syncToSheet = Boolean($('optImportSyncSheet')?.checked);
      const res = await apiPost('/seller/product/bulk', {action: 'upsert_batch', items: chunk, syncToSheet: syncToSheet ? undefined : false});
      for (const saved of res.items || []) state.overrides[saved.productId] = saved;
      state.overlayVersion = res.overlayVersion;
      state.overlayUpdatedAt = res.overlayUpdatedAt;
      done += res.count || 0;
    }
    rebuildProducts();
    progress.textContent = `✓ Đã cập nhật thành công ${done} sản phẩm trực tiếp lên antinpharma.vn!`;
    toast(`Đã đăng bán / cập nhật ${done} sản phẩm lên antinpharma.vn!`);
  } catch (err) {
    progress.textContent = `Lỗi: ${err.message}`;
    toast(err.message, 'err');
  } finally {
    $('importToPoolBtn').disabled = false;
    $('importPublishBtn').disabled = false;
  }
}

// ============================================================
// VIEW 5B: STOCK REPORT (BÁO CÁO TỒN 2 KHO ĐÀ NẴNG & BD)
// ============================================================
function buildStockReportRows() {
  const q = state.reportSearch ? stripAccents(state.reportSearch) : '';
  return state.products.map(p => {
    const st = getStockInfo(p.productId);
    return {
      product: p,
      ...st,
      mismatch: p.visible && p.sellState !== st.ruleState,
      savedByDn: st.inStockByRule && st.bd < st.threshold && st.daNang > 0,
    };
  }).filter(row => !q || row.product.haystack.includes(q));
}

function matchesReportFilter(row, filter) {
  if (filter === 'in_stock') return row.inStockByRule;
  if (filter === 'out_of_stock') return !row.inStockByRule;
  if (filter === 'low_1_9') return row.total > 0 && !row.inStockByRule;
  if (filter === 'has_dn') return row.daNang > 0;
  if (filter === 'has_bd') return row.bd > 0;
  if (filter === 'saved_by_dn') return row.savedByDn;
  if (filter === 'misa_lag') return row.misaLag;
  if (filter === 'mismatch') return row.mismatch;
  return true;
}

function renderStockReport() {
  const allRows = state.products.map(p => {
    const st = getStockInfo(p.productId);
    return {
      product: p,
      ...st,
      mismatch: p.visible && p.sellState !== st.ruleState,
      savedByDn: st.inStockByRule && st.bd < st.threshold && st.daNang > 0,
    };
  });
  const okRows = allRows.filter(r => r.inStockByRule);
  const lowRows = allRows.filter(r => !r.inStockByRule);
  const low1to9 = lowRows.filter(r => r.total > 0).length;
  const sumDaNang = allRows.reduce((s, r) => s + r.daNang, 0);
  const sumBd = allRows.reduce((s, r) => s + r.bd, 0);
  const sumTotal = allRows.reduce((s, r) => s + r.total, 0);
  const savedRows = allRows.filter(r => r.savedByDn);
  const mismatchRows = allRows.filter(r => r.mismatch);

  $('reportKpis').innerHTML = [
    {label: `Đủ hàng (Tổng ≥ ${state.minTotalStock})`, value: okRows.length, sub: `Tổng 2 kho: ${sumTotal.toLocaleString('vi-VN')} ĐV`, cls: 'kpi-green', filter: 'in_stock'},
    {label: `Hết hàng (Tổng < ${state.minTotalStock})`, value: lowRows.length, sub: `${low1to9} mã tồn 1–${state.minTotalStock - 1} · ${lowRows.length - low1to9} mã = 0`, cls: 'kpi-amber', filter: 'out_of_stock'},
    {label: 'Kho Đà Nẵng (MISA − BD)', value: sumDaNang, sub: `${allRows.filter(r => r.daNang > 0).length} mã còn hàng tại Đà Nẵng`, cls: 'kpi-blue', filter: 'has_dn'},
    {label: 'Kho Bình Dương (BD)', value: sumBd, sub: `${allRows.filter(r => r.bd > 0).length} mã còn hàng tại Bình Dương`, cls: 'kpi-brand', filter: 'has_bd'},
    {label: 'Còn hàng nhờ Kho ĐN', value: savedRows.length, sub: `Bình Dương < ${state.minTotalStock} nhưng Kho ĐN bù đủ`, cls: '', filter: 'saved_by_dn'},
  ].map(k => `
    <button type="button" class="kpi-card ${k.cls}" data-report-filter="${k.filter}">
      <span class="kpi-label">${esc(k.label)}</span>
      <strong class="kpi-value">${k.value.toLocaleString('vi-VN')}</strong>
      <span class="kpi-sub">${esc(k.sub)}</span>
    </button>
  `).join('');

  const searched = buildStockReportRows();
  const pills = [
    ['all', 'Tất cả SP web'],
    ['in_stock', `Còn hàng (≥ ${state.minTotalStock})`],
    ['out_of_stock', `Hết hàng (< ${state.minTotalStock})`],
    ['low_1_9', `Cận ngưỡng (1–${state.minTotalStock - 1})`],
    ['has_dn', 'Có hàng Kho Đà Nẵng'],
    ['has_bd', 'Có hàng Kho Bình Dương'],
    ['saved_by_dn', 'Còn nhờ Kho Đà Nẵng'],
    ['misa_lag', 'Lệch MISA < Bình Dương'],
  ];
  $('reportFilterPills').innerHTML = pills.map(([id, label]) => {
    const cnt = searched.filter(r => matchesReportFilter(r, id)).length;
    return `<button type="button" class="misa-pill ${state.reportFilter === id ? 'active' : ''}" data-report-filter="${id}">
      <span>${esc(label)}</span><b>(${cnt.toLocaleString('vi-VN')})</b>
    </button>`;
  }).join('');

  $('reportSyncMeta').textContent = `MISA: ${state.misaUpdatedAt || '…'} · Kho Bình Dương: ${formatDateTime(state.bdStocksUpdatedAt)}`;

  const filtered = searched.filter(r => matchesReportFilter(r, state.reportFilter));
  filtered.sort((a, b) => {
    if (state.reportSort === 'total_asc') return a.total - b.total || a.product.name.localeCompare(b.product.name, 'vi');
    if (state.reportSort === 'danang_desc') return b.daNang - a.daNang || b.total - a.total;
    if (state.reportSort === 'misa_desc') return b.misa - a.misa || b.total - a.total;
    if (state.reportSort === 'bd_desc') return b.bd - a.bd || b.total - a.total;
    if (state.reportSort === 'name_asc') return a.product.name.localeCompare(b.product.name, 'vi');
    return b.total - a.total || b.daNang - a.daNang;
  });

  const totalPages = Math.max(1, Math.ceil(filtered.length / state.reportPageSize));
  if (state.reportPage > totalPages) state.reportPage = totalPages;
  const start = (state.reportPage - 1) * state.reportPageSize;
  const pageItems = filtered.slice(start, start + state.reportPageSize);

  const tbody = $('reportTableBody');
  if (!pageItems.length) {
    tbody.innerHTML = '<tr><td colspan="9"><div class="empty-state"><strong>Không có sản phẩm nào khớp bộ lọc báo cáo</strong>Thử đổi từ khóa hoặc chọn bộ lọc khác.</div></td></tr>';
  } else {
    tbody.innerHTML = pageItems.map((row, idx) => {
      const p = row.product;
      const rulePill = row.inStockByRule
        ? '<span class="pill pill-green">Còn hàng</span>'
        : `<span class="pill pill-red">Hết (&lt; ${row.threshold})</span>`;
      const fixBtn = `<button type="button" class="btn-edit-pill" data-edit-id="${esc(p.productId)}">✎ Chỉnh giá / TT</button>`;
      return `<tr>
        <td class="col-stt">${start + idx + 1}</td>
        <td class="col-product">
          <div class="prod-cell">
            ${thumbMarkup(p)}
            <div class="prod-info">
              <button type="button" class="prod-title" data-edit-id="${esc(p.productId)}">${esc(p.name)}</button>
              <div class="prod-meta">
                <button type="button" class="id-chip" data-copy-id="${esc(p.productId)}">ID: ${esc(p.productId)}</button>
                ${p.brand ? `<span>${esc(p.brand)}</span>` : ''}
                <span>· ${esc(p.resolvedPrice)}</span>
                <span class="price-src-badge ${p.priceSourceKind === 'drive_daily' ? 'price-src-drive' : p.priceSourceKind === 'manual_drive' ? 'price-src-manual-drive' : 'price-src-manual'}">${p.priceSourceKind === 'drive_daily' ? 'Drive Daily' : 'Tự chỉnh'}</span>
              </div>
            </div>
          </div>
        </td>
        <td class="num-cell ${row.misa > 0 ? 'is-misa' : 'is-zero'}">${row.misa.toLocaleString('vi-VN')}</td>
        <td class="num-cell ${row.daNang > 0 ? 'is-dn' : 'is-zero'}" title="MISA (${row.misa}) − Bình Dương (${row.bd})">${row.daNang.toLocaleString('vi-VN')}${row.misaLag ? '<div class="muted-sm" style="color:#b91c1c">MISA &lt; BD</div>' : ''}</td>
        <td class="num-cell ${row.bd > 0 ? 'is-bd' : 'is-zero'}">${row.bd.toLocaleString('vi-VN')}</td>
        <td>${stockComboHtml(p, {showBar: true})}</td>
        <td>${rulePill}</td>
        <td>${p.visible ? '<span class="pill pill-green">Đang hiển thị</span>' : '<span class="pill pill-slate">Đã ẩn</span>'}</td>
        <td class="col-actions"><div class="row-actions">${fixBtn}</div></td>
      </tr>`;
    }).join('');
  }

  $('reportSummary').textContent = filtered.length
    ? `Hiển thị ${start + 1}–${Math.min(start + pageItems.length, filtered.length)} trong ${filtered.length} sản phẩm`
    : '0 sản phẩm';
  $('reportPageIndicator').textContent = `${state.reportPage} / ${totalPages}`;
  $('prevReportPage').disabled = state.reportPage <= 1;
  $('nextReportPage').disabled = state.reportPage >= totalPages;
}

// ============================================================
// VIEW 5C: PHARMA BRAND ADVERTISING BANNERS
// ============================================================
function normalizeBannerLookup(text) {
  return String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd')
    .toLowerCase().replace(/\s*&\s*/g, ' & ').replace(/\s+/g, ' ').trim();
}

function matchCatalogBrand(raw) {
  const norm = normalizeBannerLookup(raw);
  if (!norm) return '';
  const brands = [...new Set(state.products.map(p => p.brand).filter(Boolean))];
  const exact = brands.find(b => normalizeBannerLookup(b) === norm);
  if (exact) return exact;
  const compact = norm.replace(/[^a-z0-9]+/g, '');
  return compact ? (brands.find(b => normalizeBannerLookup(b).replace(/[^a-z0-9]+/g, '') === compact) || '') : '';
}

function matchCatalogCategory(raw) {
  const norm = normalizeBannerLookup(raw);
  if (!norm) return '';
  const cats = [...new Set([...CATEGORIES, ...state.products.map(p => p.category).filter(Boolean)])];
  return cats.find(c => normalizeBannerLookup(c) === norm) || '';
}

function syncBannerLinkInputUi() {
  const type = $('bnLinkType').value;
  const input = $('bnLinkValue');
  if (!input) return;
  if (type === 'brand') {
    input.disabled = false;
    input.setAttribute('list', 'brandDatalist');
    input.placeholder = 'Chọn hãng dược (VD: Johnson & Johnson, Domesco…)';
  } else if (type === 'category') {
    input.disabled = false;
    input.setAttribute('list', 'categoryDatalist');
    input.placeholder = 'Chọn danh mục (VD: Thuốc kê đơn, Dược mỹ phẩm…)';
  } else if (type === 'url') {
    input.disabled = false;
    input.removeAttribute('list');
    input.placeholder = 'https://...';
  } else {
    input.disabled = true;
    input.removeAttribute('list');
    input.value = '';
    input.placeholder = 'Tự động mở Zalo OA An Tín Pharma';
  }
}

function resetBannerForm() {
  $('bnEditIdx').value = '-1';
  $('bannerEditorHeading').textContent = 'Thêm banner quảng cáo hãng dược';
  $('bnApplyItemBtn').textContent = 'Thêm vào danh sách banner';
  $('bannerEditorForm').reset();
  $('bnActive').checked = true;
  $('bnTheme').value = 'teal';
  $('bnLinkType').value = 'brand';
  syncBannerLinkInputUi();
  $('bnClearImage').hidden = true;
  $('bnUploadStatus').textContent = '';
}

function loadBannerIntoForm(idx) {
  const b = state.banners[idx];
  if (!b) return;
  $('bnEditIdx').value = String(idx);
  $('bannerEditorHeading').textContent = `Chỉnh sửa banner #${idx + 1}`;
  $('bnApplyItemBtn').textContent = 'Cập nhật banner này';
  $('bnBrand').value = b.brand || '';
  $('bnBadge').value = b.badge || '';
  $('bnTitle').value = b.title || '';
  $('bnSubtitle').value = b.subtitle || '';
  $('bnCtaText').value = b.ctaText || '';
  $('bnTheme').value = b.theme || 'teal';
  $('bnLinkType').value = b.linkType || 'brand';
  syncBannerLinkInputUi();
  $('bnLinkValue').value = b.linkValue || '';
  $('bnImageUrl').value = b.image || '';
  $('bnClearImage').hidden = !b.image;
  $('bnActive').checked = b.active !== false;
  $('bnUploadStatus').textContent = '';
  $('bannerEditorCard').scrollIntoView({behavior: 'smooth', block: 'nearest'});
}

function renderBannersView() {
  $('bannerListCount').textContent = state.banners.length;
  const intervalSel = $('bnIntervalSec');
  if (intervalSel) {
    const valStr = String(Number.isInteger(state.bannersIntervalSec) ? state.bannersIntervalSec : 5);
    if (![...intervalSel.options].some(o => o.value === valStr)) {
      const opt = document.createElement('option');
      opt.value = valStr;
      opt.textContent = `${valStr} giây`;
      intervalSel.insertBefore(opt, intervalSel.lastElementChild);
    }
    intervalSel.value = valStr;
  }
  const cadenceLabel = state.bannersIntervalSec > 0 ? `Tự chuyển mỗi ${state.bannersIntervalSec}s` : 'Chuyển thủ công';
  $('bannerSavedMeta').textContent = state.bannersDirty
    ? `● Có thay đổi chưa xuất bản (${cadenceLabel})`
    : (state.bannersUpdatedAt ? `${cadenceLabel} · Xuất bản: ${formatDateTime(state.bannersUpdatedAt)}` : `${cadenceLabel} · Đang dùng banner mặc định`);
  const box = $('bannerListContainer');
  if (!state.banners.length) {
    box.innerHTML = `<div class="empty-state"><strong>Chưa có banner tùy chỉnh</strong>Website <strong>antinpharma.vn</strong> hiện đang tự hiển thị dải quảng cáo mặc định cho các hãng dược nổi bật (Domesco, DHG Pharma, Traphaco, Mega We Care &amp; nút đặt quảng cáo).<br>Hãy tạo banner riêng ở khung bên phải rồi bấm <strong>Lưu &amp; Xuất bản lên web</strong>!</div>`;
    return;
  }
  box.innerHTML = state.banners.map((b, idx) => {
    const imgUrl = resolveImgUrl(b.image);
    const linkDesc = b.linkType === 'zalo' ? 'Mở Zalo OA'
      : b.linkType === 'url' ? (b.linkValue || 'Link ngoài')
      : b.linkType === 'category' ? `Danh mục: ${b.linkValue}`
      : `Hãng: ${b.linkValue || b.brand || '—'}`;
    return `<div class="banner-row-card ${b.active === false ? 'is-paused' : ''}">
      <div class="banner-mini-preview theme-${esc(b.theme || 'teal')}">
        ${imgUrl ? `<img src="${esc(imgUrl)}" alt="">` : ''}
        <small>${esc(b.badge || b.brand || 'QUẢNG CÁO HÃNG DƯỢC')}</small>
        <strong>${esc(b.title || b.brand || '(Banner hình ảnh)')}</strong>
        <span>${esc(b.subtitle || linkDesc)}</span>
      </div>
      <div class="banner-row-foot">
        <div class="prod-meta">
          <span class="pill ${b.active === false ? 'pill-slate' : 'pill-green'}">${b.active === false ? 'Đang ẩn' : 'Đang chạy'}</span>
          <span>Đích: <strong>${esc(linkDesc)}</strong></span>
        </div>
        <div class="row-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-bn-move="${idx}" data-bn-dir="-1" ${idx === 0 ? 'disabled' : ''} title="Đưa lên">↑</button>
          <button type="button" class="btn btn-ghost btn-sm" data-bn-move="${idx}" data-bn-dir="1" ${idx === state.banners.length - 1 ? 'disabled' : ''} title="Đưa xuống">↓</button>
          <button type="button" class="btn btn-outline btn-sm" data-bn-toggle="${idx}">${b.active === false ? 'Bật' : 'Ẩn'}</button>
          <button type="button" class="btn btn-outline btn-sm" data-bn-edit="${idx}">Sửa</button>
          <button type="button" class="btn btn-danger-outline btn-sm" data-bn-del="${idx}">Xóa</button>
        </div>
      </div>
    </div>`;
  }).join('');
}

async function saveBannersToServer() {
  const btn = $('saveBannersBtn');
  btn.disabled = true;
  try {
    const res = await apiPost('/seller/banners/save', {
      banners: state.banners,
      intervalSec: state.bannersIntervalSec,
    });
    state.banners = res.banners || [];
    state.bannersIntervalSec = Number.isInteger(res.bannersIntervalSec) ? res.bannersIntervalSec : state.bannersIntervalSec;
    state.bannersUpdatedAt = res.bannersUpdatedAt || null;
    state.overlayVersion = res.overlayVersion;
    state.overlayUpdatedAt = res.overlayUpdatedAt;
    state.bannersDirty = false;
    updateSidebarBadges();
    renderBannersView();
    const cadenceMsg = state.bannersIntervalSec > 0 ? ` (tự chuyển mỗi ${state.bannersIntervalSec} giây)` : ' (chuyển thủ công)';
    toast(`Đã xuất bản ${state.banners.length} banner quảng cáo hãng dược lên antinpharma.vn${cadenceMsg}!`);
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    btn.disabled = false;
  }
}

// ============================================================
// VIEW 5: DRAFTS
// ============================================================
function renderDrafts() {
  const box = $('draftsContainer');
  if (!state.drafts.length) {
    box.innerHTML = '<div class="empty-state"><strong>Chưa có bản nháp nào</strong>Khi bấm “Lưu bản nháp” trong biểu mẫu Thêm sản phẩm, bản nháp sẽ hiển thị tại đây.</div>';
    return;
  }
  box.innerHTML = state.drafts.map(d => `
    <div class="order-card">
      <div class="order-card-head">
        <div>
          <strong>${esc(d.name || '(Chưa đặt tên)')}</strong>
          <div class="prod-meta">
            ${d.productId ? `<span class="id-chip">ID: ${esc(d.productId)}</span>` : ''}
            ${d.brand ? `<span>${esc(d.brand)}</span>` : ''}
            ${d.price ? `<span>· Giá: ${esc(d.price)}</span>` : ''}
            <span>· Lưu lúc ${esc(formatDateTime(d.updatedAt))}</span>
          </div>
        </div>
        <div class="row-actions">
          <button type="button" class="btn btn-primary btn-sm" data-open-draft="${esc(d.draftId)}">Tiếp tục sửa</button>
          <button type="button" class="btn btn-danger-outline btn-sm" data-delete-draft="${esc(d.draftId)}">Xóa nháp</button>
        </div>
      </div>
    </div>
  `).join('');
}

// ============================================================
// VIEW 6: ORDERS
function downloadBlobFile(bytesOrText, filename, mime) {
  const blob = new Blob([bytesOrText], {type: mime});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function dateStampFile() {
  const vn = new Date(Date.now() + 7 * 3600000);
  return vn.toISOString().slice(0, 10);
}

// ============================================================
// VIEW 5D: B2B CUSTOMERS & MISA DIRECTORY
// ============================================================
function customerReviewBadge(status) {
  if (status === 'approved') return '<span class="pill pill-green">✓ Đã duyệt</span>';
  if (status === 'needs_info') return '<span class="pill pill-amber">⚠ Cần bổ sung</span>';
  return '<span class="pill pill-slate">Chờ duyệt</span>';
}

function countCustomerDocs(biz) {
  if (!biz) return 0;
  const lic = biz.licenses || {};
  return (lic.businessReg?.files?.length || 0)
    + (lic.pharmaEligibility?.files?.length || 0)
    + (lic.gpp?.files?.length || 0)
    + (biz.idCardFiles?.length || 0)
    + (biz.pharmacyPhotoFiles?.length || 0);
}

function siteBadgeHtml(site) {
  const isThuocre = site === 'thuocre' || site === 'thuocre.vn';
  return isThuocre
    ? '<span class="pill pill-green" title="Nguồn từ website thuocre.vn">thuocre.vn</span>'
    : '<span class="pill pill-slate" title="Nguồn từ website antinpharma.vn">antinpharma.vn</span>';
}

function getFilteredCustomers() {
  const list = Array.isArray(state.customers) ? state.customers : [];
  const q = stripAccents(state.customerSearch || '');
  return list.filter(c => {
    const p = c.profile || {};
    const biz = p.business || {};
    const inv = p.invoice || {};
    const adm = c.admin || {};
    const srcSite = c.sourceSite || 'antinpharma.vn';
    if (state.customerSiteFilter !== 'all' && srcSite !== state.customerSiteFilter) {
      return false;
    }
    if (state.customerEntityFilter === '__none') {
      if (biz.entityType || biz.businessName) return false;
    } else if (state.customerEntityFilter !== 'all' && biz.entityType !== state.customerEntityFilter) {
      return false;
    }
    if (state.customerReviewFilter === 'no_misa_code') {
      if (adm.misaCode) return false;
    } else if (state.customerReviewFilter === 'has_vat') {
      if (!inv.companyName || !inv.taxCode) return false;
    } else if (state.customerReviewFilter !== 'all' && (adm.reviewStatus || 'pending') !== state.customerReviewFilter) {
      return false;
    }
    if (q) {
      const hay = stripAccents([
        p.name, c.phone, c.email, adm.misaCode, adm.reviewNote,
        biz.entityType, biz.businessName, biz.legalRep, biz.taxCode,
        biz.licenses?.businessReg?.number, biz.licenses?.pharmaEligibility?.number, biz.licenses?.gpp?.number,
        inv.companyName, inv.taxCode, inv.companyAddress, inv.email,
      ].filter(Boolean).join(' '));
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

async function loadAndRenderCustomers(force = false) {
  const tbody = $('customersTableBody');
  if (!state.customers || force) {
    tbody.innerHTML = '<tr><td colspan="5" class="muted" style="text-align:center;padding:24px">Đang tải danh sách khách hàng doanh nghiệp…</td></tr>';
    try {
      const res = await apiPost('/seller/customers', {limit: 500});
      state.customers = res.customers || [];
      state.customerMap = new Map(state.customers.map(c => [c.id, c]));
      const navBadge = $('navCustomersCount');
      if (navBadge) {
        navBadge.textContent = state.customers.length;
        navBadge.hidden = !state.customers.length;
      }
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;padding:24px;color:#b91c1c"><strong>Không tải được danh sách khách hàng:</strong> ${esc(err.message)}</td></tr>`;
      return;
    }
  }
  renderCustomersView();
}

function renderCustomersView() {
  const all = Array.isArray(state.customers) ? state.customers : [];
  const filtered = getFilteredCustomers();
  const approved = all.filter(c => c.admin?.reviewStatus === 'approved').length;
  const pending = all.filter(c => (c.admin?.reviewStatus || 'pending') === 'pending').length;
  const withMisa = all.filter(c => Boolean(c.admin?.misaCode)).length;
  const withVat = all.filter(c => Boolean(c.profile?.invoice?.companyName && c.profile?.invoice?.taxCode)).length;
  const thuocreCount = all.filter(c => (c.sourceSite || 'antinpharma.vn') === 'thuocre.vn').length;

  $('customersKpiGrid').innerHTML = [
    {label: 'Tổng khách đăng ký', value: all.length, sub: `antinpharma.vn (${all.length - thuocreCount}) · thuocre.vn (${thuocreCount})`, cls: 'kpi-slate'},
    {label: 'Đã duyệt hồ sơ', value: approved, sub: `${pending} tài khoản chờ duyệt`, cls: 'kpi-green'},
    {label: 'Đã gắn Mã KH MISA', value: withMisa, sub: `${all.length - withMisa} chưa gắn mã`, cls: 'kpi-blue'},
    {label: 'Đủ thông tin xuất HĐ VAT', value: withVat, sub: 'Sẵn sàng xuất MISA AMIS', cls: 'kpi-amber'},
  ].map(k => `<div class="kpi-card ${k.cls}"><span class="kpi-label">${esc(k.label)}</span><strong class="kpi-value">${k.value.toLocaleString('vi-VN')}</strong><span class="kpi-sub">${esc(k.sub)}</span></div>`).join('');

  const tbody = $('customersTableBody');
  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="muted" style="text-align:center;padding:26px">Không có khách hàng nào khớp bộ lọc hiện tại.</td></tr>';
  } else {
    tbody.innerHTML = filtered.map(c => {
      const p = c.profile || {};
      const biz = p.business || {};
      const inv = p.invoice || {};
      const adm = c.admin || {};
      const docCount = countCustomerDocs(biz);
      const misaCode = adm.misaCode || suggestMisaCustomerCode(c);
      const misaTag = adm.misaCode
        ? `<span class="pill pill-green">${esc(adm.misaCode)}</span>`
        : `<span class="pill pill-slate" title="Mã gợi ý tự động nếu chưa gắn mã chính thức">${esc(misaCode)} (gợi ý)</span>`;
      return `<tr>
        <td>
          <strong>${esc(biz.businessName || p.name || '—')}</strong>
          <div class="muted-sm">${siteBadgeHtml(c.sourceSite)} ${biz.entityType ? `<span class="pill pill-blue">${esc(biz.entityType)}</span> ` : ''}${c.referral?.referCode ? `<span class="pill pill-green" title="Đăng ký qua link tiếp thị liên kết">GT: ${esc(c.referral.referCode)}</span> ` : ''}${esc(p.name || '')} · <strong>${esc(c.phone || '')}</strong></div>
          ${c.email ? `<div class="muted-sm">${esc(c.email)}</div>` : ''}
        </td>
        <td>
          <div>${misaTag}</div>
          <div class="muted-sm" style="margin-top:4px">MST/CCCD: <strong>${esc(inv.taxCode || biz.taxCode || '—')}</strong></div>
          ${biz.licenses?.businessReg?.number ? `<div class="muted-sm">GPKD: ${esc(biz.licenses.businessReg.number)}</div>` : ''}
        </td>
        <td>
          ${inv.companyName ? `<strong>${esc(inv.companyName)}</strong><div class="muted-sm">${esc(inv.companyAddress || '')}</div>${inv.email ? `<div class="muted-sm">Email HĐ: ${esc(inv.email)}</div>` : ''}` : '<span class="muted-sm">Chưa nhập thông tin xuất hoá đơn</span>'}
        </td>
        <td>
          <div>${customerReviewBadge(adm.reviewStatus)}</div>
          <div class="muted-sm" style="margin-top:4px">📎 ${docCount} tệp giấy phép</div>
          <div class="muted-sm">${c.createdAt ? formatDateTime(c.createdAt) : ''}</div>
        </td>
        <td class="col-actions">
          <button type="button" class="btn btn-outline btn-sm" data-open-customer="${esc(c.id)}">Xem &amp; Duyệt</button>
        </td>
      </tr>`;
    }).join('');
  }
  $('customersSummary').textContent = `Đang hiển thị ${filtered.length} / ${all.length} khách hàng doanh nghiệp.`;
}

function renderDocButtonsHtml(customerId, files = []) {
  if (!Array.isArray(files) || !files.length) return '<span class="muted-sm">Chưa tải tệp</span>';
  return `<div class="cust-doc-chips">${files.map(f => `
    <button type="button" class="cust-doc-btn" data-admin-doc="${esc(customerId)}:${esc(f.id)}" title="${esc(f.name || '')}">
      <span class="cust-doc-tag ${f.kind === 'PDF' ? 'is-pdf' : ''}">${f.kind === 'PDF' ? 'PDF' : 'IMG'}</span>
      <span>${esc(String(f.name || 'ho-so').slice(0, 26))}</span>
    </button>`).join('')}</div>`;
}

function openCustomerDetailModal(customerId) {
  const c = state.customerMap.get(customerId);
  if (!c) return;
  state.activeCustomerId = c.id;
  const p = c.profile || {};
  const biz = p.business || {};
  const inv = p.invoice || {};
  const lic = biz.licenses || {};
  const adm = c.admin || {};
  const ships = Array.isArray(p.shippingAddresses) ? p.shippingAddresses : [];

  $('custModalTitle').textContent = biz.businessName || p.name || 'Hồ sơ khách hàng';
  $('custModalSub').textContent = `[${c.sourceSite || 'antinpharma.vn'}] · ${biz.entityType ? biz.entityType + ' · ' : ''}${c.phone}${c.email ? ' · ' + c.email : ''}${c.createdAt ? ' · ĐK: ' + formatDateTime(c.createdAt) : ''}`;

  const bizAddr = biz.address ? [biz.address, biz.ward, biz.province].filter(Boolean).join(', ') : '—';
  $('custModalContent').innerHTML = `
    <div class="cust-section-box span-2">
      <div class="cust-section-head">
        <h4>1. Thông tin doanh nghiệp &amp; Giấy phép</h4>
        ${customerReviewBadge(adm.reviewStatus)}
      </div>
      <div class="cust-kv">
        <div><span>Loại hình:</span><strong>${esc(biz.entityType || '—')}</strong></div>
        <div><span>Tên đơn vị:</span><strong>${esc(biz.businessName || '—')}</strong></div>
        <div><span>Đại diện pháp luật:</span><strong>${esc(biz.legalRep || '—')}</strong></div>
        <div><span>MST / CCCD:</span><strong>${esc(biz.taxCode || '—')}</strong></div>
        <div><span>Địa chỉ DN:</span><strong>${esc(bizAddr)}</strong></div>
      </div>
      <div class="cust-license-grid">
        <div class="cust-license-card">
          <strong>Giấy CN ĐKKD</strong>
          <div>Số: <b>${esc(lic.businessReg?.number || '—')}</b></div>
          <div>Ngày cấp: ${esc(lic.businessReg?.issueDate || '—')} · ${esc(lic.businessReg?.issuePlace || '—')}</div>
          ${renderDocButtonsHtml(c.id, lic.businessReg?.files)}
        </div>
        <div class="cust-license-card">
          <strong>Đủ ĐK kinh doanh dược</strong>
          <div>Số: <b>${esc(lic.pharmaEligibility?.number || '—')}</b></div>
          <div>Ngày cấp: ${esc(lic.pharmaEligibility?.issueDate || '—')} · ${esc(lic.pharmaEligibility?.issuePlace || '—')}</div>
          ${renderDocButtonsHtml(c.id, lic.pharmaEligibility?.files)}
        </div>
        <div class="cust-license-card">
          <strong>Giấy CN GPP / GDP</strong>
          <div>Số: <b>${esc(lic.gpp?.number || '—')}</b></div>
          <div>Ngày cấp: ${esc(lic.gpp?.issueDate || '—')} · ${esc(lic.gpp?.issuePlace || '—')}</div>
          ${renderDocButtonsHtml(c.id, lic.gpp?.files)}
        </div>
      </div>
      <div class="form-grid-2" style="margin-top:10px">
        <div class="cust-license-card"><strong>Ảnh Căn cước công dân</strong>${renderDocButtonsHtml(c.id, biz.idCardFiles)}</div>
        <div class="cust-license-card"><strong>Hình ảnh nhà thuốc / cơ sở</strong>${renderDocButtonsHtml(c.id, biz.pharmacyPhotoFiles)}</div>
      </div>
    </div>

    <div class="cust-section-box">
      <div class="cust-section-head">
        <h4>2. Thông tin xuất hoá đơn VAT</h4>
        ${inv.companyName ? `<button type="button" class="btn btn-outline btn-sm" data-copy-invoice="${esc(c.id)}">📋 Sao chép xuất HĐ</button>` : ''}
      </div>
      ${inv.companyName ? `<div class="cust-kv">
        <div><span>Tên đơn vị:</span><strong>${esc(inv.companyName)}</strong></div>
        <div><span>Mã số thuế:</span><strong>${esc(inv.taxCode || '—')}</strong></div>
        <div><span>Người mua hàng:</span><strong>${esc(inv.buyerFullName || '—')}</strong></div>
        <div><span>Địa chỉ xuất HĐ:</span><strong>${esc(inv.companyAddress || '—')}</strong></div>
        <div><span>Email nhận HĐ:</span><strong>${esc(inv.email || c.email || '—')}</strong></div>
      </div>` : '<p class="muted-sm">Khách chưa cập nhật thông tin xuất hoá đơn riêng.</p>'}
    </div>

    <div class="cust-section-box">
      <div class="cust-section-head"><h4>3. Tài khoản &amp; 4. Địa chỉ giao hàng (${ships.length})</h4></div>
      <div class="cust-kv">
        <div><span>Chủ tài khoản:</span><strong>${esc(p.name || '—')}</strong></div>
        <div><span>SĐT / Email:</span><strong>${esc(c.phone || '—')}${c.email ? ' · ' + esc(c.email) : ''}</strong></div>
        ${p.birthDate ? `<div><span>Ngày sinh:</span><strong>${esc(p.birthDate)}</strong></div>` : ''}
      </div>
      <div style="margin-top:8px;display:grid;gap:6px">
        ${ships.map(a => `<div class="cust-license-card">
          <div><strong>${esc(a.name)}</strong> · ${esc(a.phone)} ${a.isDefault ? '<span class="pill pill-green">Mặc định</span>' : ''}</div>
          <div>${esc([a.address, a.ward, a.province].filter(Boolean).join(', '))}</div>
        </div>`).join('') || '<span class="muted-sm">Chưa có địa chỉ giao hàng.</span>'}
      </div>
    </div>`;

  $('custReviewId').value = c.id;
  $('custMisaCode').value = adm.misaCode || '';
  $('custReviewStatus').value = adm.reviewStatus || 'pending';
  $('custReviewNote').value = adm.reviewNote || '';
  $('customerDetailModal').showModal();
}

// ============================================================
// VIEW 6: ORDERS & MISA AMIS INVOICE EXPORT
// ============================================================
function getFilteredOrders() {
  const list = Array.isArray(state.orders) ? state.orders : [];
  const q = stripAccents(state.orderSearch || '');
  return list.filter(order => {
    const orderSite = order.site === 'thuocre' ? 'thuocre.vn' : 'antinpharma.vn';
    if (state.orderSiteFilter !== 'all' && orderSite !== state.orderSiteFilter) return false;
    const vnDate = order.createdAt ? new Date(new Date(order.createdAt).getTime() + 7 * 3600000).toISOString().slice(0, 10) : '';
    if (state.orderFromDate && vnDate && vnDate < state.orderFromDate) return false;
    if (state.orderToDate && vnDate && vnDate > state.orderToDate) return false;
    if (q) {
      const acc = order.account || (order.accountId ? state.customerMap.get(order.accountId) : null);
      const hay = stripAccents([
        order.requestId, order.accountId, order.customer?.name, order.customer?.phone,
        order.customer?.business, order.customer?.invoice, order.customer?.address,
        acc?.admin?.misaCode, acc?.profile?.business?.businessName, acc?.profile?.invoice?.companyName,
        acc?.profile?.invoice?.taxCode, acc?.profile?.business?.taxCode,
        ...(order.items || []).map(i => `${i.productId} ${i.name}`),
      ].filter(Boolean).join(' '));
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function getSelectedOrFilteredOrders() {
  const filtered = getFilteredOrders();
  const picked = filtered.filter(o => state.selectedOrderIds.has(o.requestId));
  return picked.length ? picked : filtered;
}

function exportOrdersListToMisa(ordersToExport) {
  if (!ordersToExport.length) {
    toast('Không có đơn hàng nào để xuất Excel MISA.', 'err');
    return;
  }
  const vatMode = $('misaVatMode')?.value || 'auto';
  const warehouseCode = $('misaWarehouseCode')?.value || 'KHO_DN';
  const paymentMethod = $('misaPaymentMethod')?.value || 'Chưa thu tiền';
  const prodMap = new Map();
  for (const p of state.products) {
    const misaItem = state.misaMap?.get?.(p.productId);
    prodMap.set(String(p.productId), {
      ...p,
      misaCode: misaItem?.code || '',
      misaUnit: misaItem?.unit || '',
    });
  }
  const bytes = exportOrdersToMisaXlsx(ordersToExport, {
    customersById: state.customerMap,
    productsById: prodMap,
    vatMode,
    warehouseCode,
    paymentMethod,
  });
  const suffix = ordersToExport.length === 1
    ? String(ordersToExport[0].requestId || '').slice(0, 8).toUpperCase()
    : `${ordersToExport.length}-don`;
  downloadBlobFile(
    bytes,
    `MISA-AMIS-ChungTuBanHang-${dateStampFile()}-${suffix}.xlsx`,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  toast(`Đã xuất file Excel MISA AMIS cho ${ordersToExport.length} đơn hàng!`);
}

function renderOrdersList() {
  const box = $('ordersContainer');
  const all = Array.isArray(state.orders) ? state.orders : [];
  const filtered = getFilteredOrders();
  const selectedInFiltered = filtered.filter(o => state.selectedOrderIds.has(o.requestId)).length;
  if ($('ordersFilteredCount')) $('ordersFilteredCount').textContent = String(filtered.length);
  if ($('ordersSelectedCount')) $('ordersSelectedCount').textContent = String(selectedInFiltered);
  if ($('selectAllOrdersMisa')) {
    $('selectAllOrdersMisa').checked = filtered.length > 0 && selectedInFiltered === filtered.length;
  }
  if (!all.length) {
    box.innerHTML = '<div class="empty-state"><strong>Chưa có đơn hàng nào được ghi nhận</strong>Các yêu cầu đặt hàng khách gửi qua website sẽ tự động xuất hiện tại đây.</div>';
    return;
  }
  if (!filtered.length) {
    box.innerHTML = '<div class="empty-state"><strong>Không có đơn hàng khớp bộ lọc</strong>Hãy đổi khoảng ngày hoặc từ khóa tìm kiếm.</div>';
    return;
  }
  box.innerHTML = filtered.map(order => {
    const items = Array.isArray(order.items) ? order.items : [];
    const total = items.reduce((sum, it) => sum + (Number.isFinite(it.price) ? it.price * it.quantity : 0), 0);
    const unknown = items.filter(it => !Number.isFinite(it.price)).length;
    const acc = order.account || (order.accountId ? state.customerMap.get(order.accountId) : null);
    const p = acc?.profile || {};
    const biz = p.business || {};
    const inv = p.invoice || {};
    const misaCode = acc ? suggestMisaCustomerCode(acc) : '';
    const checked = state.selectedOrderIds.has(order.requestId);
    const pill = order.status === 'sent'
      ? '<span class="pill pill-green">Đã gửi Zalo</span>'
      : order.status === 'uncertain'
        ? '<span class="pill pill-amber">Chưa rõ kết quả</span>'
        : '<span class="pill pill-slate">Đang xử lý</span>';
    const fulfill = order.fulfillmentStatus || 'pending';
    const fulfillCls = fulfill === 'completed' ? ' is-completed' : fulfill === 'cancelled' ? ' is-cancelled' : '';
    const refBadge = acc?.referral?.referCode
      ? `<span class="pill pill-green" title="Khách tiếp thị liên kết (${esc(acc.referral.referCode)})">GT: ${esc(acc.referral.referCode)}</span>`
      : '';
    return `<div class="order-card">
      <div class="order-card-head">
        <label class="order-check-label">
          <input type="checkbox" data-order-select="${esc(order.requestId)}" ${checked ? 'checked' : ''}>
          <span>
            <strong>Đơn #${esc(String(order.requestId || '').slice(0, 8).toUpperCase())}</strong>
            ${siteBadgeHtml(order.site)}
            ${refBadge}
            <span class="muted-sm"> · ${esc(formatDateTime(order.createdAt))}${misaCode ? ` · Mã KH MISA: <b>${esc(misaCode)}</b>` : ''}</span>
          </span>
        </label>
        <div class="row-actions">
          <strong>${unknown === items.length ? 'Liên hệ' : total.toLocaleString('vi-VN') + 'đ'}</strong>
          ${pill}
          <select class="order-fulfill-select${fulfillCls}" data-order-status="${esc(order.requestId)}" data-order-account="${esc(order.accountId || '')}" aria-label="Trạng thái hoàn thành đơn hàng">
            <option value="pending"${fulfill === 'pending' ? ' selected' : ''}>Chờ xác nhận</option>
            <option value="processing"${fulfill === 'processing' ? ' selected' : ''}>Đang xử lý</option>
            <option value="completed"${fulfill === 'completed' ? ' selected' : ''}>✓ Hoàn thành</option>
            <option value="cancelled"${fulfill === 'cancelled' ? ' selected' : ''}>Đã hủy</option>
          </select>
          <button type="button" class="btn btn-outline btn-sm" data-export-single-order="${esc(order.requestId)}">📊 Xuất Excel MISA</button>
          ${acc ? `<button type="button" class="btn btn-ghost btn-sm" data-open-customer="${esc(acc.id)}">Hồ sơ KH</button>` : ''}
        </div>
      </div>
      <div class="order-b2b-meta">
        <div class="meta-box">
          <strong>Doanh nghiệp &amp; Giao hàng</strong>
          <div>${esc(order.customer?.business || [biz.entityType, biz.businessName, biz.taxCode ? `MST ${biz.taxCode}` : ''].filter(Boolean).join(' · ') || p.name || '—')}</div>
          <div>Nhận hàng: ${esc(order.customer?.name || p.name || '—')} · ${esc(order.customer?.phone || acc?.phone || '—')}</div>
          <div>Địa chỉ: ${esc(order.customer?.address || [p.address, p.ward, p.province].filter(Boolean).join(', ') || '—')}</div>
        </div>
        <div class="meta-box">
          <strong>Thông tin xuất hoá đơn VAT</strong>
          <div>${esc(order.customer?.invoice || (inv.companyName ? `${inv.companyName} · MST ${inv.taxCode || '—'} · ${inv.companyAddress || ''}` : 'Chưa có thông tin xuất HĐ VAT riêng'))}</div>
          ${(inv.email || acc?.email) ? `<div>Email nhận HĐ: <b>${esc(inv.email || acc?.email)}</b></div>` : ''}
        </div>
      </div>
      <ul class="order-items-mini">
        ${items.map(it => `<li>${esc(it.name || it.productId)} (Mã ${esc(it.productId)}) × <strong>${it.quantity}</strong> — ${Number.isFinite(it.price) ? (it.price * it.quantity).toLocaleString('vi-VN') + 'đ' : 'Liên hệ'}</li>`).join('')}
      </ul>
    </div>`;
  }).join('');
}

async function loadAndRenderOrders(force = false) {
  const box = $('ordersContainer');
  if (!state.orders || force) {
    box.innerHTML = '<div class="empty-state">Đang tải danh sách đơn hàng…</div>';
    try {
      const res = await apiPost('/seller/orders', {limit: 200});
      state.orders = res.orders || [];
      for (const o of state.orders) {
        if (o.account?.id) state.customerMap.set(o.account.id, o.account);
      }
    } catch (err) {
      box.innerHTML = `<div class="empty-state"><strong>Không tải được đơn hàng</strong>${esc(err.message)}</div>`;
      return;
    }
  }
  renderOrdersList();
}

// ============================================================
// VIEW 6B: AFFILIATE PROGRAM (TIẾP THỊ LIÊN KẾT)
// ============================================================
function formatAffVnd(amount) {
  const num = Number(amount) || 0;
  return `${Math.round(num).toLocaleString('vi-VN')} ₫`;
}

function buildAffiliateShareMessage(referralLink) {
  return `🎁 Đăng ký mới tài khoản nhà thuốc, quầy thuốc tại An Tín Pharma qua đường dẫn sau: ${referralLink}\nAn Tín Pharma — Nhà phân phối dược phẩm chính hãng, giá sỉ minh bạch dành cho nhà thuốc, quầy thuốc & phòng khám toàn quốc.`;
}

function affiliateStatusBadge(status, label) {
  if (status === 'active') return `<span class="pill pill-green">${esc(label || 'Đang tính thưởng')}</span>`;
  if (status === 'expired') return `<span class="pill pill-slate">${esc(label || 'Hết hạn 6 tháng')}</span>`;
  return `<span class="pill pill-amber">${esc(label || 'Chờ đơn đầu')}</span>`;
}

async function ensureAffiliateQr(link) {
  if (!link) return '';
  if (state.affiliateQrLink === link && state.affiliateQrUrl) {
    const img = $('affiliateQrImg');
    if (img && img.src !== state.affiliateQrUrl) img.src = state.affiliateQrUrl;
    return state.affiliateQrUrl;
  }
  try {
    const dataUrl = await renderQrToDataUrl(link, {size: 440, brandMark: true});
    state.affiliateQrLink = link;
    state.affiliateQrUrl = dataUrl;
    const img = $('affiliateQrImg');
    if (img) img.src = dataUrl;
    return dataUrl;
  } catch {
    return '';
  }
}

function currentVnMonthLabel() {
  const vn = new Date(Date.now() + 7 * 3600000);
  return `${String(vn.getUTCMonth() + 1).padStart(2, '0')}/${vn.getUTCFullYear()}`;
}

function renderAffiliateView() {
  const data = state.affiliate;
  if (!data) return;

  const kpis = data.kpis || {};
  const monthLabel = kpis.monthLabel || data.currentMonthLabel || '--/----';
  $('affKpiCustLabel').textContent = `Khách phát sinh tháng ${monthLabel}`;
  $('affKpiCustVal').textContent = String(kpis.newCustomersThisMonth || 0);
  $('affKpiCustSub').textContent = `Tổng ${kpis.totalCustomers || 0} khách đã giới thiệu`;

  $('affKpiRewardLabel').textContent = `Thưởng tháng ${monthLabel}`;
  $('affKpiRewardVal').textContent = formatAffVnd(kpis.rewardThisMonth || 0);
  $('affKpiRewardSub').textContent = `Thưởng đơn đầu: ${formatAffVnd(kpis.firstOrderRewardThisMonth || 0)}  ·  Thưởng doanh thu: ${formatAffVnd(kpis.revenueRewardThisMonth || 0)}`;

  $('affKpiGmvLabel').textContent = `GMV tháng ${monthLabel}`;
  $('affKpiGmvVal').textContent = formatAffVnd(kpis.gmvThisMonth || 0);
  $('affKpiGmvSub').textContent = `Tổng thưởng từ đầu chương trình: ${formatAffVnd(kpis.totalRewardAllTime || 0)}`;

  $('affUpdatedLine').textContent = `Dữ liệu cập nhật lần cuối vào ${data.updatedAtText || formatDateTime(data.updatedAt)}`;

  const navBadge = $('navAffiliateCount');
  if (navBadge) {
    const totalCust = Number(kpis.totalCustomers || 0);
    navBadge.textContent = String(totalCust);
    navBadge.hidden = totalCust === 0;
  }

  const allCustomers = Array.isArray(data.customers) ? data.customers : [];
  const monthly = Array.isArray(data.monthlyRewards) ? data.monthlyRewards : [];
  $('affiliateExportBtn').disabled = allCustomers.length === 0 && monthly.length === 0;

  const link = data.referralLink || '';
  $('affiliateReferralLink').value = link;
  if (link) void ensureAffiliateQr(link);

  // Customers table with live search + pagination
  const q = stripAccents(state.affiliateSearch || '');
  const filtered = q
    ? allCustomers.filter(c => stripAccents([c.name, c.contactName, c.phone, c.province, c.statusLabel].filter(Boolean).join(' ')).includes(q))
    : allCustomers;

  const totalPages = Math.max(1, Math.ceil(filtered.length / state.affiliatePageSize));
  if (state.affiliatePage > totalPages) state.affiliatePage = totalPages;
  const startIdx = (state.affiliatePage - 1) * state.affiliatePageSize;
  const slice = filtered.slice(startIdx, startIdx + state.affiliatePageSize);

  const custTbody = $('affCustomersTbody');
  if (!filtered.length) {
    custTbody.innerHTML = `<tr><td colspan="4" class="aff-empty-cell">${
      allCustomers.length
        ? 'Không tìm thấy khách hàng phù hợp với từ khóa tìm kiếm'
        : 'Chưa có khách hàng nào đăng ký bằng mã giới thiệu của bạn'
    }</td></tr>`;
    $('affCustomersFooter').textContent = `Hiển thị 0–0 trong ${filtered.length} khách hàng`;
  } else {
    custTbody.innerHTML = slice.map(c => `<tr>
      <td>
        <strong>${esc(c.name)}</strong>
        ${c.phone ? `<div class="muted-sm">${esc(c.phone)}${c.completedOrdersCount ? ` · ${c.completedOrdersCount} đơn hoàn thành` : ''}</div>` : ''}
      </td>
      <td>${esc(c.province || '—')}</td>
      <td class="text-right"><strong>${esc(formatAffVnd(c.totalReward))}</strong></td>
      <td>${affiliateStatusBadge(c.status, c.statusLabel)}</td>
    </tr>`).join('');
    $('affCustomersFooter').textContent = `Hiển thị ${startIdx + 1}–${startIdx + slice.length} trong ${filtered.length} khách hàng`;
  }
  const pager = $('affCustomersPager');
  pager.hidden = totalPages <= 1;
  if (!pager.hidden) {
    $('affPageIndicator').textContent = `${state.affiliatePage} / ${totalPages}`;
    $('affPrevPage').disabled = state.affiliatePage <= 1;
    $('affNextPage').disabled = state.affiliatePage >= totalPages;
  }

  // Monthly rewards table
  const monthTbody = $('affMonthlyTbody');
  if (!monthly.length) {
    monthTbody.innerHTML = '<tr><td colspan="5" class="aff-empty-cell">Chưa có tháng nào được chốt thưởng</td></tr>';
    $('affMonthlyFooter').textContent = 'Hiển thị 0 trong 0 tháng';
  } else {
    monthTbody.innerHTML = monthly.map(m => `<tr>
      <td><strong>${esc(m.monthLabel || m.month)}</strong></td>
      <td class="text-right">${Number(m.customers || 0).toLocaleString('vi-VN')}</td>
      <td class="text-right">${esc(formatAffVnd(m.gmv || 0))}</td>
      <td class="text-right"><strong>${esc(formatAffVnd(m.totalReward || 0))}</strong></td>
      <td class="text-right">
        <button type="button" class="btn btn-ghost btn-sm" data-aff-export-month="${esc(m.month)}">Excel</button>
      </td>
    </tr>`).join('');
    $('affMonthlyFooter').textContent = `Hiển thị ${monthly.length} trong ${monthly.length} tháng`;
  }
}

async function loadAndRenderAffiliate(force = false) {
  if (!state.affiliate) {
    const ml = currentVnMonthLabel();
    if ($('affKpiCustLabel')) $('affKpiCustLabel').textContent = `Khách phát sinh tháng ${ml}`;
    if ($('affKpiRewardLabel')) $('affKpiRewardLabel').textContent = `Thưởng tháng ${ml}`;
    if ($('affKpiGmvLabel')) $('affKpiGmvLabel').textContent = `GMV tháng ${ml}`;
  } else {
    renderAffiliateView();
  }
  const isStale = !state.affiliateLoadedAt || Date.now() - state.affiliateLoadedAt > 20000;
  if (!state.affiliate || force || isStale) {
    if (state.affiliateLoading) return;
    state.affiliateLoading = true;
    try {
      const res = await apiPost('/seller/affiliate', {});
      state.affiliate = res;
      state.affiliateLoadedAt = Date.now();
    } catch (err) {
      if (!state.affiliate || force) {
        toast(err.message || 'Không tải được dữ liệu tiếp thị liên kết.', 'err');
      }
      return;
    } finally {
      state.affiliateLoading = false;
    }
  }
  if (state.view === 'affiliate') renderAffiliateView();
}

// ============================================================
// VIEW 7: SETTINGS & GOOGLE DRIVE DATA SAN SYNC
// ============================================================
function buildAppsScriptCode(secret) {
  const sec = String(secret || 'CHANGE_ME_SECRET');
  const dataSanId = state.sheetSync?.dataSanSheetId || '1TEOQde1O0JoikDJJnIbe6sdpGl3GL76kJf1hQ_MapCU';
  const backupId = state.sheetSync?.backupSheetId || '1AlreWSLbHiXHGP9BqdMH1WC_wVyEbV3pRREXVuD3r9k';
  return `/**
 * An Tín Pharma — Seller Center -> Google Drive "Data sàn" (tab TuThem_GhiDe) & "Data sàn backup 1" (tab Sheet1)
 * Lưu ý: Tab "check" của Data sàn dùng =IMPORTRANGE từ Check Daily nên luôn ghi vào tab "TuThem_GhiDe" để không bao giờ gây #REF!.
 */
const SYNC_SECRET = ${JSON.stringify(sec)};
const DEFAULT_DATA_SAN_ID = ${JSON.stringify(dataSanId)};
const DEFAULT_BACKUP_ID = ${JSON.stringify(backupId)};
const MANUAL_TAB_NAME = 'TuThem_GhiDe';
const MANUAL_HEADERS = [
  'product_id', 'sales_region_code', 'product_name', 'brand', 'product_category',
  'retail_price_value', 'Tồn khả dụng', 'Hoạt chất', 'Chỉ định', 'link ảnh URL',
  'Quy cách', 'Chế độ', 'Trạng thái', 'Cập nhật lúc'
];

function doGet() {
  return jsonOut({ ok: true, service: 'antin-data-san-sync', tab: MANUAL_TAB_NAME, ready: true });
}

function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const body = JSON.parse(raw);
    if (!body || typeof body.secret !== 'string' || !safeEqual(body.secret, SYNC_SECRET)) {
      return jsonOut({ ok: false, error: 'Sai mã bảo mật đồng bộ (SYNC_SECRET).' });
    }
    const dataSanId = body.dataSanSheetId || DEFAULT_DATA_SAN_ID;
    const backupId = body.backupSheetId || DEFAULT_BACKUP_ID;

    if (body.action === 'ping') {
      const dsBook = SpreadsheetApp.openById(dataSanId);
      const manualSheet = ensureManualTab(dsBook);
      const bkSheet = SpreadsheetApp.openById(backupId).getSheetByName('Sheet1');
      if (!bkSheet) return jsonOut({ ok: false, error: 'Không tìm thấy tab "Sheet1" trong Data sàn backup 1.' });
      return jsonOut({
        ok: true,
        dataSanTab: MANUAL_TAB_NAME,
        dataSanRows: findLastColARow(manualSheet, 1),
        backupRows: findLastColARow(bkSheet, 1),
        message: 'Kết nối Google Drive Data sàn (tab ' + MANUAL_TAB_NAME + ') & Backup 1 thành công!',
      });
    }

    if (body.action === 'upsert') {
      const items = Array.isArray(body.items) ? body.items : [];
      if (!items.length) return jsonOut({ ok: false, error: 'Danh sách sản phẩm trống.' });
      const lock = LockService.getScriptLock();
      lock.waitLock(20000);
      try {
        const dsBook = SpreadsheetApp.openById(dataSanId);
        const manualSheet = ensureManualTab(dsBook);
        const bkSheet = SpreadsheetApp.openById(backupId).getSheetByName('Sheet1');
        if (!bkSheet) return jsonOut({ ok: false, error: 'Không mở được tab Sheet1 (Backup 1).' });
        const results = upsertAllItems(manualSheet, bkSheet, items);
        SpreadsheetApp.flush();
        return jsonOut({ ok: true, count: results.length, dataSanTab: MANUAL_TAB_NAME, results });
      } finally {
        lock.releaseLock();
      }
    }
    return jsonOut({ ok: false, error: 'Hành động không được hỗ trợ.' });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function ensureManualTab(book) {
  let sheet = book.getSheetByName(MANUAL_TAB_NAME);
  if (!sheet) sheet = book.insertSheet(MANUAL_TAB_NAME);
  const firstRow = sheet.getRange(1, 1, 1, MANUAL_HEADERS.length).getValues()[0];
  if (String(firstRow[0] || '').trim() !== 'product_id') {
    sheet.getRange(1, 1, 1, MANUAL_HEADERS.length).setValues([MANUAL_HEADERS]);
    sheet.getRange(1, 1, 1, MANUAL_HEADERS.length).setFontWeight('bold').setBackground('#fff1e6');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function upsertAllItems(manualSheet, bkSheet, items) {
  let dsLast = findLastColARow(manualSheet, 1);
  let bkLast = findLastColARow(bkSheet, 1);
  const dsIndex = buildRowIndex(manualSheet, 2, dsLast);
  const bkIndex = buildRowIndex(bkSheet, 2, bkLast);
  const results = [];
  const nowIso = new Date().toISOString();

  for (let i = 0; i < items.length; i++) {
    const it = items[i] || {};
    const id = String(it.productId || '').trim();
    if (!id) continue;
    const region = String(it.region || 'MIENNAM').trim() || 'MIENNAM';
    const key = id + '|' + region;
    const overwrite = it.overwriteExisting !== false;
    const idCell = /^\\d+$/.test(id) ? Number(id) : id;

    let dsRowNum = dsIndex[key] || 0;
    let dsAction = 'updated';
    if (!dsRowNum) { dsLast += 1; dsRowNum = dsLast; dsIndex[key] = dsRowNum; dsAction = 'appended'; }
    const dsCur = dsAction === 'updated' ? manualSheet.getRange(dsRowNum, 1, 1, 14).getValues()[0] : ['', '', '', '', '', '', '', '', '', '', '', '', '', ''];
    const dsNext = [
      idCell, region, pickCell(dsCur[2], it.name, overwrite), pickCell(dsCur[3], it.brand, overwrite),
      pickCell(dsCur[4], it.category, overwrite), pickNumCell(dsCur[5], it.priceThousands, overwrite),
      pickStockCell(dsCur[6], it.bdStock, overwrite), pickCell(dsCur[7], it.active, overwrite),
      pickCell(dsCur[8], it.indication, overwrite), pickCell(dsCur[9], it.imageUrl, overwrite),
      pickCell(dsCur[10], it.spec, overwrite), pickCell(dsCur[11], it.modeLabel || 'Tự thêm', true),
      pickCell(dsCur[12], it.availability || 'in_stock', true), nowIso,
    ];
    manualSheet.getRange(dsRowNum, 1, 1, 14).setValues([dsNext]);
    if (typeof dsNext[5] === 'number') manualSheet.getRange(dsRowNum, 6).setNumberFormat('#,##0.000');

    let bkRowNum = bkIndex[key] || 0;
    let bkAction = 'updated';
    if (!bkRowNum) { bkLast += 1; bkRowNum = bkLast; bkIndex[key] = bkRowNum; bkAction = 'appended'; }
    const bkCur = bkAction === 'updated' ? bkSheet.getRange(bkRowNum, 1, 1, 10).getValues()[0] : ['', '', '', '', '', '', '', '', '', ''];
    const bkNext = [
      idCell, region, pickCell(bkCur[2], it.name, overwrite), pickCell(bkCur[3], it.brand, overwrite),
      pickCell(bkCur[4], it.category, overwrite), pickNumCell(bkCur[5], it.priceVnd, overwrite),
      pickStockCell(bkCur[6], it.bdStock, overwrite), pickCell(bkCur[7], it.active, overwrite),
      pickCell(bkCur[8], it.indication, overwrite), pickCell(bkCur[9], it.imageUrl, overwrite),
    ];
    bkSheet.getRange(bkRowNum, 1, 1, 10).setValues([bkNext]);
    if (typeof bkNext[5] === 'number') bkSheet.getRange(bkRowNum, 6).setNumberFormat('#,##0');

    results.push({ productId: id, dataSanTab: MANUAL_TAB_NAME, dataSanAction: dsAction, dataSanRow: dsRowNum, backupAction: bkAction, backupRow: bkRowNum });
  }
  return results;
}

function findLastColARow(sheet, headerRow) {
  const maxRow = sheet.getLastRow();
  if (maxRow <= headerRow) return headerRow;
  const colA = sheet.getRange(1, 1, maxRow, 1).getValues();
  for (let r = maxRow - 1; r >= headerRow; r--) {
    if (String(colA[r][0] === null || colA[r][0] === undefined ? '' : colA[r][0]).trim() !== '') return r + 1;
  }
  return headerRow;
}
function buildRowIndex(sheet, startRow, lastRow) {
  const map = {};
  if (lastRow < startRow) return map;
  const vals = sheet.getRange(startRow, 1, lastRow - startRow + 1, 2).getValues();
  for (let i = 0; i < vals.length; i++) {
    const id = String(vals[i][0] === null || vals[i][0] === undefined ? '' : vals[i][0]).trim();
    const reg = String(vals[i][1] === null || vals[i][1] === undefined ? '' : vals[i][1]).trim();
    if (id && reg) map[id + '|' + reg] = startRow + i;
  }
  return map;
}
function pickCell(cur, next, overwrite) {
  const n = next === null || next === undefined ? '' : String(next).trim();
  const c = cur === null || cur === undefined ? '' : String(cur).trim();
  if (n !== '') return overwrite || c === '' ? n : cur;
  return cur;
}
function pickNumCell(cur, next, overwrite) {
  if (typeof next === 'number' && isFinite(next) && next > 0) return overwrite || cur === '' || cur === null || cur === undefined ? next : cur;
  return cur;
}
function pickStockCell(cur, next, overwrite) {
  if (typeof next === 'number' && isFinite(next) && next >= 0) return overwrite || cur === '' || cur === null || cur === undefined ? Math.round(next) : cur;
  return cur === '' || cur === null || cur === undefined ? 0 : cur;
}
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
`;
}

async function pushProductsToSheetUi(productIds, {allCustom = false, label = ''} = {}) {
  if (!state.sheetSync?.configured) {
    toast('Chưa kết nối Apps Script ghi Data sàn — đang mở trang Cài đặt & Đồng bộ để dán URL Web App.', 'err');
    setView('settings');
    return;
  }
  const msg = allCustom
    ? 'Đồng bộ tất cả sản phẩm tự thêm tay lên Google Drive Data sàn & Backup 1?'
    : `Ghi / Ghi đè đầy đủ ${label || `${productIds.length} sản phẩm`} vào Google Drive Data sàn & Backup 1?`;
  if (!confirm(msg)) return;
  try {
    const res = await apiPost('/seller/sheet-sync/push', allCustom ? {allCustom: true, overwriteExisting: true} : {productIds, overwriteExisting: true});
    for (const saved of res.items || []) state.overrides[saved.productId] = saved;
    if (res.syncedCount === 0) {
      toast(res.message || 'Không có sản phẩm nào cần đồng bộ thêm.');
      return;
    }
    rebuildProducts();
    renderCurrentView();
    const first = res.results?.[0];
    const rowDetail = res.syncedCount === 1 && first?.dataSanRow
      ? ` (Data sàn #${first.dataSanRow}${first.backupRow ? `, Backup 1 #${first.backupRow}` : ''})`
      : '';
    toast(`☁ Đã ghi đầy đủ ${res.syncedCount} sản phẩm vào Google Drive Data sàn & Backup 1${rowDetail}!`);
  } catch (err) {
    toast(err.message, 'err');
  }
}

async function loadSheetSyncConfig() {
  try {
    const res = await apiPost('/seller/sheet-sync/config', {action: 'get'});
    state.sheetSync = res.config || state.sheetSync;
    state.sheetWebhookSecret = res.webhookSecret || '';
    renderSettingsSheetCard();
  } catch {}
}

function renderSettingsSheetCard() {
  const cfg = state.sheetSync || {};
  const badge = $('cfgSheetStatusBadge');
  if (badge) {
    badge.className = `pill ${cfg.configured ? 'pill-green' : 'pill-amber'}`;
    badge.textContent = cfg.configured ? '● Đã kết nối realtime' : '○ Chưa kết nối';
  }
  if ($('cfgSheetWebhookUrl') && document.activeElement !== $('cfgSheetWebhookUrl')) {
    $('cfgSheetWebhookUrl').value = cfg.webhookUrl || '';
  }
  if ($('cfgSheetWebhookSecret')) {
    $('cfgSheetWebhookSecret').value = state.sheetWebhookSecret || cfg.secretPreview || '';
  }
  if ($('cfgAutoSyncCustom')) {
    $('cfgAutoSyncCustom').checked = cfg.autoSyncCustom !== false;
  }
  const lastTestEl = $('cfgSheetLastTest');
  if (lastTestEl) {
    if (cfg.lastTestAt) {
      lastTestEl.textContent = `${cfg.lastTestOk ? '✓' : '⚠'} ${cfg.lastTestMessage || ''} (${formatDateTime(cfg.lastTestAt)})`;
    } else {
      const pendingCnt = state.products.filter(p => p.source === 'custom' && p.sheetSync?.status !== 'synced').length;
      lastTestEl.textContent = pendingCnt > 0
        ? `Hiện có ${pendingCnt} sản phẩm tự thêm đang chờ đồng bộ lên Data sàn.`
        : 'Chưa kiểm tra kết nối Web App.';
    }
  }
}

function renderSettings() {
  $('settingsSyncDetails').innerHTML = renderSyncRows() + `
    <div class="sync-row"><span>Cơ chế bảo vệ</span><strong>Hàng tự thêm &amp; ghi đè không bị Sheet sync ghi đè</strong></div>
    <div class="sync-row"><span>Bảo mật giá bán</span><strong>Giá riêng tư chỉ trả qua Worker khi khách đăng nhập</strong></div>
  `;
  renderSettingsSheetCard();
  void loadSheetSyncConfig();
}

// ============================================================
// EVENT WIRING
// ============================================================
function bindEvents() {
  // Login
  $('toggleLoginPassword').addEventListener('click', () => {
    const inp = $('loginPassword');
    const show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    $('toggleLoginPassword').textContent = show ? 'Ẩn' : 'Hiện';
  });

  $('loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('loginSubmit');
    $('loginError').hidden = true;
    btn.disabled = true;
    btn.textContent = 'Đang đăng nhập…';
    try {
      const res = await apiPost('/seller/login', {
        username: $('loginUsername').value.trim(),
        password: $('loginPassword').value,
      }, {auth: false});
      saveSession(res.token);
      state.admin = res.admin;
      showApp();
      setView(initialViewFromHash());
      await loadBootstrap();
      toast('Đăng nhập Seller Center thành công!');
    } catch (err) {
      $('loginError').textContent = err.message;
      $('loginError').hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Đăng nhập Seller Center';
    }
  });

  $('logoutBtn').addEventListener('click', async () => {
    try { await apiPost('/seller/logout', {}); } catch {}
    clearSession();
    showLogin();
  });

  // Sidebar & Navigation
  $('openSidebar').addEventListener('click', openMobileSidebar);
  $('closeSidebar').addEventListener('click', closeMobileSidebar);
  $('sidebarBackdrop').addEventListener('click', closeMobileSidebar);
  $('toggleProductsNav').addEventListener('click', () => {
    const group = $('navProductsGroup');
    const open = group.classList.toggle('open');
    $('toggleProductsNav').setAttribute('aria-expanded', String(open));
  });

  document.addEventListener('click', async e => {
    const navBtn = e.target.closest('[data-view]');
    if (navBtn) {
      const target = navBtn.dataset.view;
      if (target === 'editor') openProductEditor(null);
      else setView(target);
      return;
    }

    const jumpBtn = e.target.closest('[data-view-jump]');
    if (jumpBtn) {
      setView(jumpBtn.dataset.viewJump);
      return;
    }

    const tabJump = e.target.closest('[data-filter-tab]');
    if (tabJump) {
      state.statusTab = tabJump.dataset.filterTab;
      state.page = 1;
      setView('products');
      return;
    }

    const actionBtn = e.target.closest('[data-action]');
    if (actionBtn) {
      if (actionBtn.dataset.action === 'new-product') openProductEditor(null);
      else if (actionBtn.dataset.action === 'open-catalog-picker') openCatalogPicker();
      return;
    }

    const statusTab = e.target.closest('[data-status-tab]');
    if (statusTab) {
      state.statusTab = statusTab.dataset.statusTab;
      state.page = 1;
      if (state.statusTab === 'misa' && !state.misaLoaded && !state.misaLoading) {
        void loadMisaInventory({refresh: false, silent: false});
      }
      renderProductList();
      return;
    }

    const misaFilterBtn = e.target.closest('[data-misa-filter]');
    if (misaFilterBtn) {
      state.misaFilter = misaFilterBtn.dataset.misaFilter;
      state.page = 1;
      renderProductList();
      return;
    }

    const misaPublishBtn = e.target.closest('[data-misa-publish]');
    if (misaPublishBtn) {
      const item = state.misaMap.get(misaPublishBtn.dataset.misaPublish);
      if (item) openProductEditor(misaItemToEditorProduct(item), {fromPool: true});
      return;
    }

    const reportFilterBtn = e.target.closest('[data-report-filter]');
    if (reportFilterBtn) {
      state.reportFilter = reportFilterBtn.dataset.reportFilter;
      state.reportPage = 1;
      renderStockReport();
      return;
    }

    const useDrivePriceBtn = e.target.closest('[data-use-drive-price]');
    if (useDrivePriceBtn) {
      await revertProductPriceToDrive(useDrivePriceBtn.dataset.useDrivePrice);
      return;
    }

    const editBtn = e.target.closest('[data-edit-id]');
    if (editBtn) {
      const prod = state.productMap.get(editBtn.dataset.editId);
      if (prod) openProductEditor(prod);
      return;
    }

    const resetBtn = e.target.closest('[data-reset-id]');
    if (resetBtn) {
      await resetProductOverride(resetBtn.dataset.resetId);
      return;
    }

    const pushSheetBtn = e.target.closest('[data-push-sheet-id]');
    if (pushSheetBtn) {
      const id = pushSheetBtn.dataset.pushSheetId;
      const p = state.productMap.get(id);
      await pushProductsToSheetUi([id], {label: p ? `"${p.name}" (#${id})` : `#${id}`});
      return;
    }

    const copyBtn = e.target.closest('[data-copy-id]');
    if (copyBtn) {
      const id = copyBtn.dataset.copyId;
      try { await navigator.clipboard.writeText(id); toast(`Đã sao chép ID: ${id}`); } catch {}
      return;
    }

    const inlineEditBtn = e.target.closest('[data-edit-inline-price]');
    if (inlineEditBtn) {
      state.inlinePriceId = inlineEditBtn.dataset.editInlinePrice;
      renderProductList();
      return;
    }

    const saveInlineBtn = e.target.closest('[data-save-inline-price]');
    if (saveInlineBtn) {
      const id = saveInlineBtn.dataset.saveInlinePrice;
      const inp = document.querySelector(`[data-inline-price-input="${CSS.escape(id)}"]`);
      await saveInlinePrice(id, inp?.value ?? '');
      return;
    }

    if (e.target.closest('[data-cancel-inline-price]')) {
      state.inlinePriceId = null;
      renderProductList();
      return;
    }

    const pickBtn = e.target.closest('[data-pick-product]');
    if (pickBtn) {
      const id = pickBtn.dataset.pickProduct;
      const src = pickBtn.dataset.pickSource;
      const item = src === 'pool'
        ? state.pickerPoolItems.find(i => String(i.productId) === id)
        : src === 'misa'
          ? (state.misaMap.has(id) ? misaItemToEditorProduct(state.misaMap.get(id)) : null)
          : state.productMap.get(id);
      $('catalogPickerDialog').close();
      if (item) openProductEditor(item, {fromPool: true});
      return;
    }

    const bulkBtn = e.target.closest('[data-bulk]');
    if (bulkBtn) {
      const action = bulkBtn.dataset.bulk;
      const ids = [...state.selectedIds];
      if (!ids.length) return;
      if (action === 'adjust_price') {
        $('bulkPriceDesc').textContent = `Áp dụng cho ${ids.length} sản phẩm đã chọn.`;
        $('bulkPriceDialog').showModal();
        return;
      }
      if (action === 'push_sheet') {
        await pushProductsToSheetUi(ids);
        state.selectedIds.clear();
        renderProductList();
        return;
      }
      if (action === 'use_drive_price') {
        if (!confirm(`Chuyển ${ids.length} sản phẩm đã chọn về dùng giá tự động theo Drive Daily?`)) return;
        try {
          const res = await apiPost('/seller/product/bulk', {action: 'use_drive_price', productIds: ids});
          for (const saved of res.items || []) state.overrides[saved.productId] = saved;
          state.selectedIds.clear();
          state.overlayVersion = res.overlayVersion;
          state.overlayUpdatedAt = res.overlayUpdatedAt;
          rebuildProducts();
          renderProductList();
          toast(`🤖 Đã chuyển ${res.count} sản phẩm về dùng giá Drive Daily.`);
        } catch (err) { toast(err.message, 'err'); }
        return;
      }
      if (action === 'reset') {
        if (!confirm(`Khôi phục ${ids.length} sản phẩm về Google Sheet (và xóa các sản phẩm tự thêm trong danh sách chọn)?`)) return;
        try {
          const res = await apiPost('/seller/product/bulk', {action: 'reset_override', productIds: ids});
          for (const id of ids) delete state.overrides[id];
          state.selectedIds.clear();
          state.overlayVersion = res.overlayVersion;
          state.overlayUpdatedAt = res.overlayUpdatedAt;
          rebuildProducts();
          renderProductList();
          toast(`Đã khôi phục ${res.count} sản phẩm.`);
        } catch (err) { toast(err.message, 'err'); }
        return;
      }
      try {
        const res = await apiPost('/seller/product/bulk', {action: 'set_status', productIds: ids, status: action});
        for (const saved of res.items || []) state.overrides[saved.productId] = saved;
        state.selectedIds.clear();
        state.overlayVersion = res.overlayVersion;
        state.overlayUpdatedAt = res.overlayUpdatedAt;
        rebuildProducts();
        renderProductList();
        toast(`Đã cập nhật trạng thái ${res.count} sản phẩm lên antinpharma.vn!`);
      } catch (err) { toast(err.message, 'err'); }
      return;
    }

    const openDraftBtn = e.target.closest('[data-open-draft]');
    if (openDraftBtn) {
      const draft = state.drafts.find(d => d.draftId === openDraftBtn.dataset.openDraft);
      if (draft) openProductEditor(null, {draft});
      return;
    }

    const bnMove = e.target.closest('[data-bn-move]');
    if (bnMove) {
      const idx = Number(bnMove.dataset.bnMove), dir = Number(bnMove.dataset.bnDir);
      const next = idx + dir;
      if (next >= 0 && next < state.banners.length) {
        [state.banners[idx], state.banners[next]] = [state.banners[next], state.banners[idx]];
        state.bannersDirty = true;
        renderBannersView();
      }
      return;
    }
    const bnToggle = e.target.closest('[data-bn-toggle]');
    if (bnToggle) {
      const idx = Number(bnToggle.dataset.bnToggle);
      if (state.banners[idx]) {
        state.banners[idx].active = state.banners[idx].active === false;
        state.bannersDirty = true;
        updateSidebarBadges();
        renderBannersView();
      }
      return;
    }
    const bnEdit = e.target.closest('[data-bn-edit]');
    if (bnEdit) { loadBannerIntoForm(Number(bnEdit.dataset.bnEdit)); return; }
    const bnDel = e.target.closest('[data-bn-del]');
    if (bnDel) {
      const idx = Number(bnDel.dataset.bnDel);
      state.banners.splice(idx, 1);
      state.bannersDirty = true;
      resetBannerForm();
      updateSidebarBadges();
      renderBannersView();
      return;
    }

    const delDraftBtn = e.target.closest('[data-delete-draft]');
    if (delDraftBtn) {
      const draftId = delDraftBtn.dataset.deleteDraft;
      try {
        await apiPost('/seller/draft/delete', {draftId});
        state.drafts = state.drafts.filter(d => d.draftId !== draftId);
        updateSidebarBadges();
        renderDrafts();
        toast('Đã xóa bản nháp.');
      } catch (err) { toast(err.message, 'err'); }
      return;
    }
  });

  // Table inline change events
  $('productTableBody').addEventListener('change', async e => {
    const check = e.target.closest('[data-row-check]');
    if (check) {
      const id = check.dataset.rowCheck;
      if (check.checked) state.selectedIds.add(id);
      else state.selectedIds.delete(id);
      updateBulkBar();
      return;
    }
    const misaCheck = e.target.closest('[data-misa-check]');
    if (misaCheck) {
      const code = misaCheck.dataset.misaCheck;
      if (misaCheck.checked) state.selectedMisaCodes.add(code);
      else state.selectedMisaCodes.delete(code);
      updateBulkBar();
      return;
    }
    const visSel = e.target.closest('[data-quick-visibility]');
    if (visSel) {
      await saveQuickVisibility(visSel.dataset.quickVisibility, visSel.value !== 'hidden');
    }
  });

  $('productTableBody').addEventListener('keydown', async e => {
    const inp = e.target.closest('[data-inline-price-input]');
    if (!inp) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      await saveInlinePrice(inp.dataset.inlinePriceInput, inp.value);
    } else if (e.key === 'Escape') {
      state.inlinePriceId = null;
      renderProductList();
    }
  });

  $('productTableHead').addEventListener('change', e => {
    if (e.target.id !== 'selectAllRows') return;
    if (state.statusTab === 'misa') {
      const checks = $('productTableBody').querySelectorAll('[data-misa-check]');
      checks.forEach(cb => {
        cb.checked = e.target.checked;
        if (e.target.checked) state.selectedMisaCodes.add(cb.dataset.misaCheck);
        else state.selectedMisaCodes.delete(cb.dataset.misaCheck);
      });
    } else {
      const checks = $('productTableBody').querySelectorAll('[data-row-check]');
      checks.forEach(cb => {
        cb.checked = e.target.checked;
        if (e.target.checked) state.selectedIds.add(cb.dataset.rowCheck);
        else state.selectedIds.delete(cb.dataset.rowCheck);
      });
    }
    updateBulkBar();
  });

  $('misaWarehouseFilter').addEventListener('change', e => {
    state.misaWarehouse = e.target.value;
    state.page = 1;
    renderProductList();
  });
  $('refreshMisaBtn').addEventListener('click', () => void loadMisaInventory({refresh: true, silent: false}));
  $('clearMisaSelectionBtn').addEventListener('click', () => {
    state.selectedMisaCodes.clear();
    renderProductList();
  });
  $('bulkMisaPublishBtn').addEventListener('click', async () => {
    const codes = [...state.selectedMisaCodes];
    if (!codes.length) return;
    const ok = confirm(`Đăng bán / cập nhật ngay ${codes.length} sản phẩm MISA đã chọn lên website antinpharma.vn?`);
    if (!ok) return;
    const btn = $('bulkMisaPublishBtn');
    btn.disabled = true;
    try {
      const batch = codes.map(code => {
        const item = state.misaMap.get(code);
        if (!item) return null;
        const existing = state.productMap.get(code);
        const mode = existing?.inSheet ? 'override' : 'custom';
        const priceNum = item.lastSellPrice > 0 ? Math.max(100, Math.round(item.lastSellPrice / 100) * 100) : null;
        const st = getStockInfo(code);
        const payload = {
          productId: code,
          mode,
          visible: true,
          stockMode: 'auto',
          ...(mode === 'custom' ? {
            availability: st.ruleState,
            warehouses: {
              dn: st.inStockByRule && st.daNang > 0 ? 'in_stock' : 'out_of_stock',
              bd: st.inStockByRule && st.bd > 0 ? 'in_stock' : 'out_of_stock',
            },
          } : {}),
        };
        if (mode === 'custom') {
          payload.name = item.name;
          payload.category = guessCategoryFromMisa(item);
          payload.spec = item.unit || '';
          payload.priceMode = 'manual';
          payload.price = priceNum ? priceNum : 'Liên hệ';
        } else if (!existing.resolvedPrice || existing.resolvedPrice === 'Liên hệ') {
          if (priceNum) { payload.priceMode = 'manual'; payload.price = priceNum; }
        }
        return payload;
      }).filter(Boolean);
      let done = 0;
      for (let i = 0; i < batch.length; i += 200) {
        const res = await apiPost('/seller/product/bulk', {action: 'upsert_batch', items: batch.slice(i, i + 200)});
        for (const saved of res.items || []) state.overrides[saved.productId] = saved;
        state.overlayVersion = res.overlayVersion;
        state.overlayUpdatedAt = res.overlayUpdatedAt;
        done += res.count || 0;
      }
      state.selectedMisaCodes.clear();
      rebuildProducts();
      renderProductList();
      toast(`Đã đăng bán / cập nhật ${done} sản phẩm kho MISA lên antinpharma.vn!`);
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      btn.disabled = false;
    }
  });

  // Search & filters (debounced for snappy typing across 770+ products & 1,400+ MISA items)
  $('productSearch').addEventListener('input', e => {
    state.search = e.target.value;
    $('clearProductSearch').hidden = !state.search;
    state.page = 1;
    clearTimeout(productSearchTimer);
    productSearchTimer = setTimeout(() => renderProductList(), 120);
  });
  $('clearProductSearch').addEventListener('click', () => {
    $('productSearch').value = '';
    state.search = '';
    $('clearProductSearch').hidden = true;
    state.page = 1;
    renderProductList();
  });
  $('filterCategory').addEventListener('change', e => { state.category = e.target.value; state.page = 1; renderProductList(); });
  $('filterSource').addEventListener('change', e => { state.source = e.target.value; state.page = 1; renderProductList(); });
  $('resetProductFilters').addEventListener('click', () => {
    state.search = ''; state.category = 'all'; state.source = 'all'; state.page = 1;
    state.misaFilter = 'all'; state.misaWarehouse = 'all';
    if (state.statusTab !== 'misa') state.statusTab = 'all';
    $('productSearch').value = ''; $('clearProductSearch').hidden = true;
    $('filterCategory').value = 'all'; $('filterSource').value = 'all';
    if ($('misaWarehouseFilter')) $('misaWarehouseFilter').value = 'all';
    renderProductList();
  });
  $('productPageSize').addEventListener('change', e => { state.pageSize = Number(e.target.value) || 25; state.page = 1; renderProductList(); });
  $('prevProductPage').addEventListener('click', () => { if (state.page > 1) { state.page--; renderProductList(); } });
  $('nextProductPage').addEventListener('click', () => { state.page++; renderProductList(); });

  $('topbarRefresh').addEventListener('click', async () => {
    state.affiliate = null;
    state.affiliateLoadedAt = 0;
    const isAff = state.view === 'affiliate';
    await Promise.all([
      loadBootstrap({forceFreshCatalogue: true, silent: isAff}),
      loadMisaInventory({refresh: true, silent: true}),
      ...(isAff ? [loadAndRenderAffiliate(true)] : []),
    ]);
    toast(isAff ? 'Đã làm mới dữ liệu chương trình tiếp thị liên kết.' : 'Đã làm mới danh mục website và kho MISA.');
  });

  $('exportCsvBtn').addEventListener('click', () => {
    if (state.statusTab === 'misa') {
      const rows = getMisaSearchMatched().filter(item => matchesMisaSubFilter(item, state.misaFilter));
      const csv = exportMisaToCsv(rows);
      const blob = new Blob([csv], {type: 'text/csv;charset=utf-8'});
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `antin-kho-misa-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast(`Đã xuất ${rows.length} sản phẩm kho MISA ra file CSV.`);
      return;
    }
    const rows = state.products.filter(p => matchesBaseFilters(p) && matchesStatusTab(p, state.statusTab)).map(p => {
      const st = getStockInfo(p.productId);
      return {...p, misaStock: st.misa, daNangStock: st.daNang, bdStock: st.bd, totalStock: st.total};
    });
    const csv = exportProductsToCsv(rows);
    const blob = new Blob([csv], {type: 'text/csv;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `antin-bao-cao-ton-2-kho-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`Đã xuất ${rows.length} sản phẩm kèm tồn Kho Đà Nẵng & Kho BD ra file CSV.`);
  });

  // Stock report view events
  $('reportSearch').addEventListener('input', e => {
    state.reportSearch = e.target.value;
    state.reportPage = 1;
    clearTimeout(reportSearchTimer);
    reportSearchTimer = setTimeout(() => renderStockReport(), 120);
  });
  $('reportSort').addEventListener('change', e => { state.reportSort = e.target.value; state.reportPage = 1; renderStockReport(); });
  $('reportPageSize').addEventListener('change', e => { state.reportPageSize = Number(e.target.value) || 30; state.reportPage = 1; renderStockReport(); });
  $('prevReportPage').addEventListener('click', () => { if (state.reportPage > 1) { state.reportPage--; renderStockReport(); } });
  $('nextReportPage').addEventListener('click', () => { state.reportPage++; renderStockReport(); });
  $('reportRefreshBtn').addEventListener('click', async () => {
    await Promise.all([loadBootstrap({silent: true}), loadMisaInventory({refresh: true, silent: false})]);
    renderStockReport();
  });
  $('reportExportCsvBtn').addEventListener('click', () => {
    const rows = buildStockReportRows().filter(r => matchesReportFilter(r, state.reportFilter)).map(r => ({
      ...r.product, misaStock: r.misa, daNangStock: r.daNang, bdStock: r.bd, totalStock: r.total,
    }));
    const csv = exportProductsToCsv(rows);
    const blob = new Blob([csv], {type: 'text/csv;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `antin-bao-cao-ton-2-kho-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`Đã xuất báo cáo tồn 2 kho (${rows.length} sản phẩm).`);
  });

  // Pharma brand banner manager events
  $('addBannerBtn').addEventListener('click', () => { resetBannerForm(); $('bnBrand').focus(); });
  $('resetBannerFormBtn').addEventListener('click', resetBannerForm);
  $('saveBannersBtn').addEventListener('click', () => void saveBannersToServer());
  $('bnIntervalSec')?.addEventListener('change', e => {
    const sec = Number(e.target.value);
    state.bannersIntervalSec = Number.isInteger(sec) && (sec === 0 || (sec >= 2 && sec <= 30)) ? sec : 5;
    state.bannersDirty = true;
    renderBannersView();
  });
  $('bnImageUrl').addEventListener('input', e => { $('bnClearImage').hidden = !e.target.value.trim(); });
  $('bnClearImage').addEventListener('click', () => { $('bnImageUrl').value = ''; $('bnClearImage').hidden = true; $('bnUploadStatus').textContent = ''; });
  $('bnImageFile').addEventListener('change', async e => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    $('bnUploadStatus').textContent = 'Đang tối ưu & tải ảnh banner…';
    try {
      const {dataUrl, size} = await compressImageFile(file);
      const res = await apiPost('/seller/media/upload', {dataBase64: dataUrl, filename: file.name});
      $('bnImageUrl').value = res.path || res.url;
      $('bnClearImage').hidden = false;
      $('bnUploadStatus').textContent = `✓ Đã tải lên (${Math.round((res.size || size) / 1024)} KB)`;
      toast('Đã tải ảnh banner lên máy chủ An Tín.');
    } catch (err) {
      $('bnUploadStatus').textContent = '';
      toast(err.message, 'err');
    }
  });
  $('bnLinkType').addEventListener('change', syncBannerLinkInputUi);
  syncBannerLinkInputUi();
  $('bannerEditorForm').addEventListener('submit', e => {
    e.preventDefault();
    const editIdx = Number($('bnEditIdx').value);
    const rawBrand = $('bnBrand').value.trim();
    const brand = matchCatalogBrand(rawBrand) || rawBrand;
    const title = $('bnTitle').value.trim();
    const image = $('bnImageUrl').value.trim();
    let linkType = $('bnLinkType').value;
    let linkValue = $('bnLinkValue').value.trim() || (linkType === 'brand' ? brand : '');
    let autoCorrectedNote = '';
    if (!title && !image) { toast('Vui lòng nhập tiêu đề hoặc chọn ảnh banner.', 'err'); return; }
    if (linkType === 'url' && !/^https:\/\//i.test(linkValue)) { toast('Đường dẫn đích phải bắt đầu bằng https://', 'err'); return; }
    if (linkType === 'category') {
      const matchedCat = matchCatalogCategory(linkValue);
      if (matchedCat) {
        linkValue = matchedCat;
      } else {
        const matchedBrand = matchCatalogBrand(linkValue) || matchCatalogBrand(brand);
        if (matchedBrand) {
          linkType = 'brand';
          linkValue = matchedBrand;
          autoCorrectedNote = ` (tự động nhận diện đích là Hãng dược: ${matchedBrand})`;
        }
      }
    } else if (linkType === 'brand') {
      const matchedBrand = matchCatalogBrand(linkValue) || matchCatalogBrand(brand);
      if (matchedBrand) linkValue = matchedBrand;
    }
    const entry = {
      id: (editIdx >= 0 && state.banners[editIdx]?.id) ? state.banners[editIdx].id : ('bn-' + Date.now().toString(36)),
      active: $('bnActive').checked,
      badge: $('bnBadge').value.trim(),
      brand,
      title,
      subtitle: $('bnSubtitle').value.trim(),
      ctaText: $('bnCtaText').value.trim() || (brand ? `Xem sản phẩm ${brand} →` : 'Xem ngay →'),
      linkType,
      linkValue: linkType === 'zalo' ? '' : linkValue,
      theme: $('bnTheme').value || 'teal',
      image,
    };
    if (editIdx >= 0 && editIdx < state.banners.length) {
      state.banners[editIdx] = entry;
      toast(`Đã cập nhật banner${autoCorrectedNote} — bấm "Lưu & Xuất bản lên web" để áp dụng.`);
    } else {
      if (state.banners.length >= 12) { toast('Tối đa 12 banner quảng cáo.', 'err'); return; }
      state.banners.push(entry);
      toast(`Đã thêm banner${autoCorrectedNote} — bấm "Lưu & Xuất bản lên web" để áp dụng.`);
    }
    state.bannersDirty = true;
    resetBannerForm();
    updateSidebarBadges();
    renderBannersView();
  });

  // Editor interactions
  const activateManualPrice = () => {
    if ($('editMode').value === 'override') {
      const manualRadio = document.querySelector('input[name="priceSourceMode"][value="manual"]');
      if (manualRadio && !manualRadio.checked) {
        manualRadio.checked = true;
        applyPriceSourceModeUi();
      }
    }
  };
  document.querySelectorAll('input[name="priceSourceMode"]').forEach(r => {
    r.addEventListener('change', applyPriceSourceModeUi);
  });
  $('fSyncToSheet').addEventListener('change', updateEditorSaveLabel);
  $('fProductId').addEventListener('input', e => renderEditorStockSummary(e.target.value));

  $('generateIdBtn').addEventListener('click', () => {
    $('fProductId').value = generateNextCustomId();
    renderEditorStockSummary($('fProductId').value);
    $('fName').focus();
  });
  $('fPrice').addEventListener('input', () => {
    activateManualPrice();
    updatePricePreview();
  });
  $('fContactPrice').addEventListener('change', () => {
    activateManualPrice();
    updatePricePreview();
  });
  $('fImageUrl').addEventListener('input', e => updateImagePreview(e.target.value));
  $('clearImageBtn').addEventListener('click', () => {
    $('fImageUrl').value = '';
    $('imageUploadStatus').textContent = '';
    updateImagePreview('');
  });
  $('fImageFile').addEventListener('change', async e => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    $('imageUploadStatus').textContent = 'Đang tối ưu & tải ảnh lên…';
    try {
      const {dataUrl, size} = await compressImageFile(file);
      const res = await apiPost('/seller/media/upload', {dataBase64: dataUrl, filename: file.name});
      $('fImageUrl').value = res.url;
      updateImagePreview(res.url);
      $('imageUploadStatus').textContent = `✓ Đã tải lên (${Math.round((res.size || size) / 1024)} KB)`;
      toast('Đã tải ảnh sản phẩm lên máy chủ An Tín.');
    } catch (err) {
      $('imageUploadStatus').textContent = '';
      toast(err.message, 'err');
    }
  });

  $('editorCancelBtn').addEventListener('click', () => setView('products'));
  $('editorResetBtn').addEventListener('click', () => resetProductOverride($('fProductId').value.trim()));

  $('editorDraftBtn').addEventListener('click', async () => {
    const payload = collectEditorPayload();
    try {
      const res = await apiPost('/seller/draft/save', payload);
      state.drafts = [res.draft, ...state.drafts.filter(d => d.draftId !== res.draft.draftId)];
      $('editDraftId').value = res.draft.draftId;
      updateSidebarBadges();
      toast('Đã lưu bản nháp.');
    } catch (err) { toast(err.message, 'err'); }
  });

  $('productEditorForm').addEventListener('submit', async e => {
    e.preventDefault();
    $('editorError').hidden = true;
    const payload = collectEditorPayload();
    if (!payload.productId) {
      $('editorError').textContent = 'Vui lòng nhập ID sản phẩm hoặc bấm "Tự tạo mã AT".';
      $('editorError').hidden = false;
      $('fProductId').focus();
      return;
    }
    if (payload.mode === 'custom' && payload.name.length < 2) {
      $('editorError').textContent = 'Vui lòng nhập Tên sản phẩm (tối thiểu 2 ký tự).';
      $('editorError').hidden = false;
      $('fName').focus();
      return;
    }
    $('editorSaveBtn').disabled = true;
    try {
      const res = await apiPost('/seller/product/save', payload);
      state.overrides[res.item.productId] = res.item;
      if (payload.draftId) state.drafts = state.drafts.filter(d => d.draftId !== payload.draftId);
      state.overlayVersion = res.overlayVersion;
      state.overlayUpdatedAt = res.overlayUpdatedAt;
      rebuildProducts();
      const ssr = res.sheetSyncResult;
      if (ssr?.ok) {
        const first = ssr.results?.[0];
        const detail = first?.dataSanRow ? ` (Data sàn #${first.dataSanRow}${first.backupRow ? `, Backup 1 #${first.backupRow}` : ''})` : '';
        toast(`☁ Đã lưu "${res.item.name || res.item.productId}" & cập nhật đầy đủ vào Google Drive Data sàn${detail}!`);
      } else if (ssr && !ssr.configured) {
        toast(`Đã lưu "${res.item.name || res.item.productId}" lên antinpharma.vn (đang chờ nối Apps Script trong Cài đặt để ghi vào Data sàn).`);
      } else if (ssr && ssr.status === 'error') {
        toast(`Đã lưu lên web, nhưng chưa ghi được vào Data sàn: ${ssr.error || 'Lỗi kết nối'}`, 'err');
      } else {
        toast(`Đã lưu "${res.item.name || res.item.productId}" và đồng bộ lên antinpharma.vn!`);
      }
      setView('products');
    } catch (err) {
      $('editorError').textContent = err.message;
      $('editorError').hidden = false;
    } finally {
      $('editorSaveBtn').disabled = false;
    }
  });

  // Editor step highlight
  document.querySelectorAll('.step-link').forEach(link => {
    link.addEventListener('click', () => {
      document.querySelectorAll('.step-link').forEach(l => l.classList.toggle('active', l === link));
    });
  });

  // Catalog Picker Modal
  $('closePickerModal').addEventListener('click', () => $('catalogPickerDialog').close());
  $('pickerSearch').addEventListener('input', e => {
    state.pickerQuery = e.target.value;
    $('clearPickerSearch').hidden = !state.pickerQuery;
    state.pickerPage = 1;
    clearTimeout(state.pickerTimer);
    state.pickerTimer = setTimeout(() => void refreshPickerResults(), 180);
  });
  $('clearPickerSearch').addEventListener('click', () => {
    $('pickerSearch').value = '';
    state.pickerQuery = '';
    $('clearPickerSearch').hidden = true;
    state.pickerPage = 1;
    void refreshPickerResults();
  });
  document.querySelectorAll('.scope-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.scope-tab').forEach(t => t.classList.toggle('active', t === tab));
      state.pickerScope = tab.dataset.scope;
      state.pickerPage = 1;
      if ((state.pickerScope === 'misa' || state.pickerScope === 'all') && !state.misaLoaded && !state.misaLoading) {
        void loadMisaInventory({refresh: false, silent: true});
      }
      void refreshPickerResults();
    });
  });
  $('pickerPageSize').addEventListener('change', e => {
    state.pickerPageSize = Number(e.target.value) || 5;
    state.pickerPage = 1;
    void refreshPickerResults();
  });
  $('prevPickerPage').addEventListener('click', () => { if (state.pickerPage > 1) { state.pickerPage--; void refreshPickerResults(); } });
  $('nextPickerPage').addEventListener('click', () => { state.pickerPage++; void refreshPickerResults(); });

  // Bulk price modal
  $('closeBulkPriceModal').addEventListener('click', () => $('bulkPriceDialog').close());
  $('cancelBulkPrice').addEventListener('click', () => $('bulkPriceDialog').close());
  $('bulkPriceMode').addEventListener('change', e => {
    const fixed = e.target.value === 'fixed';
    $('bulkPercentGroup').hidden = fixed;
    $('bulkFixedGroup').hidden = !fixed;
  });
  $('bulkPriceForm').addEventListener('submit', async e => {
    e.preventDefault();
    const ids = [...state.selectedIds];
    if (!ids.length) return;
    const mode = $('bulkPriceMode').value;
    try {
      const res = mode === 'fixed'
        ? await apiPost('/seller/product/bulk', {action: 'set_price', productIds: ids, price: $('bulkFixedPrice').value.trim() || 'Liên hệ'})
        : await apiPost('/seller/product/bulk', {action: 'adjust_price', productIds: ids, percent: Number($('bulkPercent').value), roundStep: Number($('bulkRoundStep').value)});
      for (const saved of res.items || []) state.overrides[saved.productId] = saved;
      state.selectedIds.clear();
      state.overlayVersion = res.overlayVersion;
      state.overlayUpdatedAt = res.overlayUpdatedAt;
      $('bulkPriceDialog').close();
      rebuildProducts();
      renderProductList();
      toast(`Đã cập nhật giá cho ${res.count} sản phẩm${res.skipped ? ` (bỏ qua ${res.skipped} mã Liên hệ)` : ''}.`);
    } catch (err) { toast(err.message, 'err'); }
  });

  // Import file & dropzone
  const handleFile = async file => {
    if (!file) return;
    try {
      const lower = file.name.toLowerCase();
      let table;
      if (lower.endsWith('.xlsx')) table = await parseXlsx(await file.arrayBuffer());
      else if (lower.endsWith('.json')) table = parseJsonTable(await file.text());
      else table = parseCsv(await file.text());
      loadImportTable(table, file.name);
    } catch (err) {
      toast(err.message || 'Không đọc được file đã chọn.', 'err');
    }
  };
  $('importFileInput').addEventListener('change', e => {
    void handleFile(e.target.files?.[0]);
    e.target.value = '';
  });
  const dropzone = $('importDropzone');
  dropzone.addEventListener('dragover', e => { e.preventDefault(); dropzone.classList.add('dragover'); });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', e => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    void handleFile(e.dataTransfer?.files?.[0]);
  });

  $('parsePasteBtn').addEventListener('click', () => {
    const raw = $('importPasteText').value.trim();
    if (!raw) { toast('Vui lòng dán dữ liệu bảng hoặc JSON trước.', 'err'); return; }
    try {
      const table = raw.startsWith('[') || raw.startsWith('{') ? parseJsonTable(raw) : parseCsv(raw);
      loadImportTable(table, 'Dữ liệu dán trực tiếp');
    } catch (err) { toast(err.message, 'err'); }
  });

  $('mappingGrid').addEventListener('change', e => {
    const sel = e.target.closest('[data-map-field]');
    if (!sel || !state.importMapping) return;
    state.importMapping[sel.dataset.mapField] = sel.value;
    recomputeImportPreview();
  });
  ['optOnlySouth', 'optPriceMultiplier', 'optForceStatus'].forEach(id => {
    $(id).addEventListener('change', recomputeImportPreview);
  });
  $('resetImportBtn').addEventListener('click', () => {
    state.importTable = null;
    state.importNormalized = null;
    $('importPreviewSection').hidden = true;
  });
  $('importToPoolBtn').addEventListener('click', () => void runPoolImport());
  $('importPublishBtn').addEventListener('click', () => void runLiveBatchPublish());

  $('clearPoolBtn').addEventListener('click', async () => {
    if (!state.poolCount) { toast('Kho tra cứu đang trống.'); return; }
    if (!confirm(`Xóa toàn bộ ${state.poolCount} sản phẩm trong Kho tra cứu Thuocsi? (Không ảnh hưởng các sản phẩm đang bán trên antinpharma.vn)`)) return;
    try {
      await apiPost('/seller/pool/clear', {});
      state.poolCount = 0;
      updateSidebarBadges();
      toast('Đã xóa Kho tra cứu Thuocsi.');
    } catch (err) { toast(err.message, 'err'); }
  });

  // Pending sheet sync banner & Settings Drive connector
  $('syncPendingSheetBtn').addEventListener('click', () => void pushProductsToSheetUi([], {allCustom: true}));
  $('syncAllCustomToSheetBtn').addEventListener('click', () => void pushProductsToSheetUi([], {allCustom: true}));
  $('genSheetSecretBtn').addEventListener('click', async () => {
    if (!confirm('Tạo mã bảo mật SYNC_SECRET mới? (Bạn sẽ cần dán lại mã Apps Script mới vào Data sàn nếu đã cài trước đó)')) return;
    try {
      const res = await apiPost('/seller/sheet-sync/config', {action: 'generate_secret'});
      state.sheetSync = res.config;
      state.sheetWebhookSecret = res.webhookSecret || '';
      renderSettingsSheetCard();
      toast('Đã tạo mã bảo mật SYNC_SECRET mới.');
    } catch (err) { toast(err.message, 'err'); }
  });
  $('copyAppsScriptBtn').addEventListener('click', async () => {
    if (!state.sheetWebhookSecret) await loadSheetSyncConfig();
    const code = buildAppsScriptCode(state.sheetWebhookSecret);
    try {
      await navigator.clipboard.writeText(code);
      toast('📋 Đã sao chép mã Apps Script (Code.gs) đầy đủ kèm mã bảo mật! Mở Data sàn → Extensions → Apps Script để dán.');
    } catch {
      toast('Trình duyệt chặn sao chép tự động — hãy mở hướng dẫn bên dưới.', 'err');
    }
  });
  $('sheetSyncConfigForm').addEventListener('submit', async e => {
    e.preventDefault();
    const fb = $('sheetSyncFeedback');
    fb.hidden = true;
    fb.classList.remove('is-error');
    const btn = $('saveSheetSyncBtn');
    btn.disabled = true;
    btn.textContent = 'Đang lưu & kiểm tra…';
    try {
      const webhookUrl = $('cfgSheetWebhookUrl').value.trim();
      const res = await apiPost('/seller/sheet-sync/config', {
        action: 'save',
        webhookUrl,
        webhookSecret: state.sheetWebhookSecret || undefined,
        autoSyncCustom: $('cfgAutoSyncCustom').checked,
        test: Boolean(webhookUrl),
      });
      state.sheetSync = res.config;
      state.sheetWebhookSecret = res.webhookSecret || state.sheetWebhookSecret;
      renderSettingsSheetCard();
      $('settingsSyncDetails').innerHTML = renderSyncRows() + `
        <div class="sync-row"><span>Cơ chế bảo vệ</span><strong>Hàng tự thêm &amp; ghi đè không bị Sheet sync ghi đè</strong></div>
        <div class="sync-row"><span>Bảo mật giá bán</span><strong>Giá riêng tư chỉ trả qua Worker khi khách đăng nhập</strong></div>
      `;
      fb.textContent = webhookUrl
        ? `✓ ${res.config?.lastTestMessage || 'Đã lưu và kiểm tra kết nối Google Drive Data sàn thành công!'}`
        : '✓ Đã cập nhật cấu hình đồng bộ Data sàn.';
      fb.hidden = false;
      toast(webhookUrl ? 'Đã kết nối ghi tự động vào Google Drive Data sàn!' : 'Đã lưu cấu hình.');
    } catch (err) {
      fb.textContent = err.message;
      fb.classList.add('is-error');
      fb.hidden = false;
      toast(err.message, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = '🔌 Lưu & Kiểm tra kết nối';
    }
  });

  // Customers & MISA AMIS export interactions
  $('refreshCustomersBtn')?.addEventListener('click', () => void loadAndRenderCustomers(true));
  $('customerSearchInput')?.addEventListener('input', e => { state.customerSearch = e.target.value; renderCustomersView(); });
  $('customerSiteFilter')?.addEventListener('change', e => { state.customerSiteFilter = e.target.value; renderCustomersView(); });
  $('customerEntityFilter')?.addEventListener('change', e => { state.customerEntityFilter = e.target.value; renderCustomersView(); });
  $('customerReviewFilter')?.addEventListener('change', e => { state.customerReviewFilter = e.target.value; renderCustomersView(); });
  $('exportCustomersMisaBtn')?.addEventListener('click', () => {
    const list = getFilteredCustomers();
    if (!list.length) { toast('Chưa có khách hàng nào để xuất.', 'err'); return; }
    downloadBlobFile(
      exportCustomersToMisaXlsx(list),
      `MISA-AMIS-DanhMucKhachHang-${dateStampFile()}.xlsx`,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    toast(`Đã xuất danh mục ${list.length} khách hàng chuẩn MISA AMIS (.xlsx)!`);
  });
  $('exportCustomersCsvBtn')?.addEventListener('click', () => {
    const list = getFilteredCustomers();
    if (!list.length) { toast('Chưa có khách hàng nào để xuất.', 'err'); return; }
    downloadBlobFile(exportCustomersToCsv(list), `KhachHang-AnTin-${dateStampFile()}.csv`, 'text/csv;charset=utf-8');
    toast(`Đã xuất ${list.length} khách hàng ra file CSV!`);
  });
  $('closeCustModalBtn')?.addEventListener('click', () => $('customerDetailModal')?.close());
  $('suggestCustMisaCodeBtn')?.addEventListener('click', () => {
    const c = state.customerMap.get($('custReviewId').value);
    if (!c) return;
    $('custMisaCode').value = suggestMisaCustomerCode({...c, admin: {...c.admin, misaCode: ''}});
  });
  $('exportSingleCustMisaBtn')?.addEventListener('click', () => {
    const c = state.customerMap.get($('custReviewId').value);
    if (!c) return;
    const code = $('custMisaCode').value.trim().toUpperCase();
    const snap = {...c, admin: {...c.admin, misaCode: code || c.admin?.misaCode || ''}};
    downloadBlobFile(
      exportCustomersToMisaXlsx([snap]),
      `MISA-AMIS-KhachHang-${suggestMisaCustomerCode(snap)}.xlsx`,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    toast('Đã xuất file Excel khách hàng chuẩn MISA AMIS!');
  });
  $('custReviewForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('saveCustReviewBtn');
    btn.disabled = true;
    try {
      const res = await apiPost('/seller/customer/review', {
        customerId: $('custReviewId').value,
        misaCode: $('custMisaCode').value.trim().toUpperCase(),
        reviewStatus: $('custReviewStatus').value,
        reviewNote: $('custReviewNote').value.trim(),
      });
      if (res.customer) {
        state.customerMap.set(res.customer.id, res.customer);
        if (Array.isArray(state.customers)) {
          const idx = state.customers.findIndex(x => x.id === res.customer.id);
          if (idx >= 0) state.customers[idx] = res.customer;
          else state.customers.unshift(res.customer);
        }
        if (Array.isArray(state.orders)) {
          state.orders.forEach(o => { if (o.accountId === res.customer.id) o.account = res.customer; });
        }
      }
      if (state.view === 'customers') renderCustomersView();
      if (state.view === 'orders') renderOrdersList();
      $('customerDetailModal')?.close();
      toast('Đã lưu trạng thái duyệt & Mã khách hàng MISA!');
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      btn.disabled = false;
    }
  });

  // Orders & MISA AMIS invoice export interactions
  $('refreshOrdersBtn').addEventListener('click', () => void loadAndRenderOrders(true));
  $('orderSearchInput')?.addEventListener('input', e => { state.orderSearch = e.target.value; renderOrdersList(); });
  $('orderSiteFilter')?.addEventListener('change', e => { state.orderSiteFilter = e.target.value; renderOrdersList(); });
  $('orderFromDate')?.addEventListener('change', e => { state.orderFromDate = e.target.value; renderOrdersList(); });
  $('orderToDate')?.addEventListener('change', e => { state.orderToDate = e.target.value; renderOrdersList(); });
  $('selectAllOrdersMisa')?.addEventListener('change', e => {
    const filtered = getFilteredOrders();
    if (e.target.checked) filtered.forEach(o => state.selectedOrderIds.add(o.requestId));
    else filtered.forEach(o => state.selectedOrderIds.delete(o.requestId));
    renderOrdersList();
  });
  $('exportOrdersMisaBtn')?.addEventListener('click', () => exportOrdersListToMisa(getSelectedOrFilteredOrders()));
  $('exportOrderCustomersMisaBtn')?.addEventListener('click', () => {
    const ordersToUse = getSelectedOrFilteredOrders();
    const uniq = new Map();
    for (const o of ordersToUse) {
      const acc = o.account || (o.accountId ? state.customerMap.get(o.accountId) : null);
      if (acc?.id) uniq.set(acc.id, acc);
    }
    const list = [...uniq.values()];
    if (!list.length) { toast('Không tìm thấy hồ sơ khách hàng tương ứng trong các đơn đã chọn.', 'err'); return; }
    downloadBlobFile(
      exportCustomersToMisaXlsx(list),
      `MISA-AMIS-KhachHang-TheoDon-${dateStampFile()}.xlsx`,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    toast(`Đã xuất danh mục ${list.length} khách hàng của các đơn đã chọn chuẩn MISA AMIS!`);
  });
  // Affiliate view interactions
  $('affiliateCustomerSearch')?.addEventListener('input', e => {
    state.affiliateSearch = e.target.value;
    if ($('clearAffiliateSearch')) $('clearAffiliateSearch').hidden = !state.affiliateSearch;
    state.affiliatePage = 1;
    renderAffiliateView();
  });
  $('clearAffiliateSearch')?.addEventListener('click', () => {
    state.affiliateSearch = '';
    if ($('affiliateCustomerSearch')) $('affiliateCustomerSearch').value = '';
    $('clearAffiliateSearch').hidden = true;
    state.affiliatePage = 1;
    renderAffiliateView();
  });
  $('affPrevPage')?.addEventListener('click', () => {
    if (state.affiliatePage > 1) { state.affiliatePage--; renderAffiliateView(); }
  });
  $('affNextPage')?.addEventListener('click', () => {
    state.affiliatePage++;
    renderAffiliateView();
  });
  $('affiliateCopyLinkBtn')?.addEventListener('click', async () => {
    const link = $('affiliateReferralLink')?.value.trim() || state.affiliate?.referralLink || '';
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      toast('Đã sao chép link giới thiệu!');
    } catch {
      $('affiliateReferralLink')?.select();
      toast('Không thể sao chép tự động — hãy bấm Ctrl+C.', 'err');
    }
  });
  $('affiliateDownloadQrBtn')?.addEventListener('click', async () => {
    const link = state.affiliate?.referralLink || $('affiliateReferralLink')?.value.trim() || '';
    if (!link) return;
    const dataUrl = await ensureAffiliateQr(link);
    if (!dataUrl) { toast('Chưa tạo được ảnh mã QR.', 'err'); return; }
    const code = state.affiliate?.config?.referCode || 'antin';
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `an-tin-pharma-qr-gioi-thieu-${code}.png`;
    a.click();
    toast('Đã tải xuống mã QR giới thiệu khách hàng!');
  });
  $('affiliateShareBtn')?.addEventListener('click', () => {
    const link = state.affiliate?.referralLink || $('affiliateReferralLink')?.value.trim() || '';
    if (!link) return;
    const ta = $('affiliateShareText');
    ta.value = buildAffiliateShareMessage(link);
    $('affiliateShareDialog').showModal();
    ta.scrollTop = 0;
    $('copyAffiliateShareBtn')?.focus();
  });
  $('closeAffiliateShareBtn')?.addEventListener('click', () => $('affiliateShareDialog')?.close());
  $('copyAffiliateShareBtn')?.addEventListener('click', async () => {
    const text = $('affiliateShareText')?.value || '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      toast('Đã sao chép nội dung chia sẻ!');
      $('affiliateShareDialog')?.close();
    } catch {
      $('affiliateShareText')?.select();
      toast('Không thể sao chép tự động — hãy bấm Ctrl+C.', 'err');
    }
  });
  $('affiliateExportBtn')?.addEventListener('click', () => {
    const data = state.affiliate;
    if (!data || (!data.customers?.length && !data.monthlyRewards?.length)) return;
    const bytes = exportAffiliateToXlsx({
      customers: data.customers || [],
      monthlyRewards: data.monthlyRewards || [],
      referCode: data.config?.referCode || '',
    });
    downloadBlobFile(
      bytes,
      `AnTin-TiepThiLienKet-${dateStampFile()}.xlsx`,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    toast('Đã xuất báo cáo chương trình tiếp thị liên kết (.xlsx)!');
  });

  document.addEventListener('change', async e => {
    const statusSel = e.target.closest('[data-order-status]');
    if (statusSel) {
      const requestId = statusSel.dataset.orderStatus;
      const accountId = statusSel.dataset.orderAccount || '';
      const nextStatus = statusSel.value;
      const ord = (state.orders || []).find(o => o.requestId === requestId);
      const prevStatus = ord?.fulfillmentStatus || 'pending';
      statusSel.disabled = true;
      try {
        const res = await apiPost('/seller/order/status', {requestId, accountId, fulfillmentStatus: nextStatus});
        if (ord && res.order) {
          ord.fulfillmentStatus = res.order.fulfillmentStatus;
          ord.completedAt = res.order.completedAt;
          ord.fulfillmentUpdatedAt = res.order.fulfillmentUpdatedAt;
        }
        state.affiliate = null;
        renderOrdersList();
        const labelMap = {pending: 'Chờ xác nhận', processing: 'Đang xử lý', completed: 'Hoàn thành', cancelled: 'Đã hủy'};
        toast(`Đã cập nhật đơn #${String(requestId).slice(0, 8).toUpperCase()} → ${labelMap[nextStatus] || nextStatus}.`);
      } catch (err) {
        statusSel.value = prevStatus;
        toast(err.message || 'Không cập nhật được trạng thái đơn hàng.', 'err');
      } finally {
        statusSel.disabled = false;
      }
      return;
    }
    const cb = e.target.closest('[data-order-select]');
    if (!cb) return;
    const id = cb.dataset.orderSelect;
    if (cb.checked) state.selectedOrderIds.add(id);
    else state.selectedOrderIds.delete(id);
    const filtered = getFilteredOrders();
    const selCount = filtered.filter(o => state.selectedOrderIds.has(o.requestId)).length;
    if ($('ordersSelectedCount')) $('ordersSelectedCount').textContent = String(selCount);
    if ($('selectAllOrdersMisa')) $('selectAllOrdersMisa').checked = filtered.length > 0 && selCount === filtered.length;
  });
  document.addEventListener('click', async e => {
    const expAffMonth = e.target.closest('[data-aff-export-month]');
    if (expAffMonth) {
      const mKey = expAffMonth.dataset.affExportMonth;
      const data = state.affiliate;
      const monthRow = (data?.monthlyRewards || []).find(m => m.month === mKey);
      if (!monthRow) return;
      const monthCustomers = (data.customers || [])
        .filter(c => Boolean(c?.byMonth?.[mKey]))
        .map(c => {
          const ms = c.byMonth[mKey];
          return {
            ...c,
            completedOrdersCount: ms.orders,
            gmv: ms.gmv,
            firstOrderReward: ms.firstOrderReward,
            revenueReward: ms.revenueReward,
            totalReward: ms.totalReward,
          };
        });
      const bytes = exportAffiliateToXlsx({
        customers: monthCustomers,
        monthlyRewards: [monthRow],
        referCode: data.config?.referCode || '',
      });
      downloadBlobFile(
        bytes,
        `AnTin-TiepThiLienKet-${mKey}.xlsx`,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      toast(`Đã xuất báo cáo tiếp thị liên kết tháng ${monthRow.monthLabel}!`);
      return;
    }
    const openCust = e.target.closest('[data-open-customer]');
    if (openCust) {
      const id = openCust.dataset.openCustomer;
      if (!state.customerMap.has(id)) await loadAndRenderCustomers(true);
      openCustomerDetailModal(id);
      return;
    }
    const expSingle = e.target.closest('[data-export-single-order]');
    if (expSingle) {
      const ord = (state.orders || []).find(o => o.requestId === expSingle.dataset.exportSingleOrder);
      if (ord) exportOrdersListToMisa([ord]);
      return;
    }
    const copyInv = e.target.closest('[data-copy-invoice]');
    if (copyInv) {
      const c = state.customerMap.get(copyInv.dataset.copyInvoice);
      const inv = c?.profile?.invoice;
      if (!inv?.companyName) return;
      const txt = [
        `Tên đơn vị: ${inv.companyName}`,
        `MST: ${inv.taxCode || ''}`,
        `Địa chỉ: ${inv.companyAddress || ''}`,
        inv.buyerFullName ? `Người mua hàng: ${inv.buyerFullName}` : '',
        (inv.email || c?.email) ? `Email nhận HĐ: ${inv.email || c.email}` : '',
      ].filter(Boolean).join('\n');
      try { await navigator.clipboard.writeText(txt); toast('Đã sao chép thông tin xuất hoá đơn VAT!'); }
      catch { toast('Không sao chép được tự động.', 'err'); }
      return;
    }
    const docBtn = e.target.closest('[data-admin-doc]');
    if (docBtn) {
      const [customerId, docId] = docBtn.dataset.adminDoc.split(':');
      docBtn.disabled = true;
      try {
        const res = await apiPost('/seller/customer/doc', {customerId, docId});
        const dataUrl = res.doc?.dataUrl;
        if (!dataUrl) throw new Error('Không tải được nội dung tệp.');
        const w = window.open('', '_blank', 'noopener,noreferrer');
        if (w) {
          w.document.title = res.doc.name || 'Hồ sơ khách hàng';
          w.document.write(res.doc.kind === 'PDF'
            ? `<iframe src="${dataUrl}" style="width:100%;height:100vh;border:0"></iframe>`
            : `<img src="${dataUrl}" style="max-width:100%;display:block;margin:auto">`);
          w.document.close();
        }
      } catch (err) {
        toast(err.message, 'err');
      } finally {
        docBtn.disabled = false;
      }
    }
  });

  // Password change
  $('changePasswordForm').addEventListener('submit', async e => {
    e.preventDefault();
    const fb = $('pwdFeedback');
    fb.hidden = true;
    fb.classList.remove('is-error');
    const cur = $('curPwd').value;
    const next = $('newPwd').value;
    const conf = $('confirmPwd').value;
    if (next !== conf) {
      fb.textContent = 'Mật khẩu nhập lại chưa khớp.';
      fb.classList.add('is-error');
      fb.hidden = false;
      return;
    }
    try {
      await apiPost('/seller/password', {currentPassword: cur, newPassword: next});
      $('changePasswordForm').reset();
      fb.textContent = '✓ Đã đổi mật khẩu quản trị thành công. Các phiên đăng nhập cũ đã được đăng xuất.';
      fb.hidden = false;
      toast('Đã cập nhật mật khẩu quản trị.');
    } catch (err) {
      fb.textContent = err.message;
      fb.classList.add('is-error');
      fb.hidden = false;
    }
  });
}

// ============================================================
// BOOT
// ============================================================
function bindAsyncClassificationScripts() {
  const onReady = () => {
    initClassificationSelectors();
    if (state.products.length) {
      rebuildProducts();
      renderCurrentView();
    }
  };
  const g = document.getElementById('scGroupsScript');
  if (g && !window.ANTIN_GROUPS) g.addEventListener('load', onReady, {once: true});
  const d = document.getElementById('scDeptsScript');
  if (d && !window.ANTIN_DEPARTMENTS) d.addEventListener('load', onReady, {once: true});
}

const HASH_VIEW_MAP = {
  '#dashboard': 'dashboard',
  '#products': 'products',
  '#stock-report': 'stock-report',
  '#import': 'import',
  '#drafts': 'drafts',
  '#banners': 'banners',
  '#customers': 'customers',
  '#orders': 'orders',
  '#affiliate': 'affiliate',
  '#settings': 'settings',
};

function initialViewFromHash() {
  return HASH_VIEW_MAP[String(location.hash || '').toLowerCase()] || 'products';
}

async function init() {
  initClassificationSelectors();
  bindAsyncClassificationScripts();
  bindEvents();

  window.addEventListener('hashchange', () => {
    const target = HASH_VIEW_MAP[String(location.hash || '').toLowerCase()];
    if (target && !$('appShell').hidden && state.view !== target) {
      setView(target);
    }
  });

  if (COOKIE_MODE) {
    try { localStorage.removeItem(TOKEN_KEY); } catch {}
    let hasHint = false;
    try { hasHint = localStorage.getItem(HINT_KEY) === '1'; } catch {}
    if (!hasHint) {
      showLogin();
      return;
    }
    state.cookieAuth = true;
    showApp();
    const hydrated = restoreBootCache('cookie');
    if (hydrated) rebuildProducts();
    setView(initialViewFromHash());
    await loadBootstrap({silent: hydrated});
    return;
  }

  let savedToken = '';
  try { savedToken = localStorage.getItem(TOKEN_KEY) || ''; } catch {}
  if (!savedToken) {
    showLogin();
    return;
  }
  state.token = savedToken;
  showApp();
  const hydrated = restoreBootCache(savedToken.slice(0, 12));
  if (hydrated) rebuildProducts();
  setView(initialViewFromHash());
  // Skip redundant /seller/me round-trip: /seller/bootstrap validates the session directly (401 -> loginGate).
  await loadBootstrap({silent: hydrated});
}

void init();
