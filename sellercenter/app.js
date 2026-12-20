import {
  stripAccents, parseCsv, parseXlsx, parseJsonTable,
  detectHeaderMapping, normalizeImportRows, exportProductsToCsv,
} from './spreadsheet.js';

const CFG = window.ANTIN_SELLER_CONFIG || {};
const API_BASE = String(CFG.API_BASE || '').replace(/\/+$/, '');
const STOREFRONT_URL = String(CFG.STOREFRONT_URL || 'https://antinpharma.vn').replace(/\/+$/, '');
const CATEGORIES = Array.isArray(CFG.CATEGORIES) && CFG.CATEGORIES.length
  ? CFG.CATEGORIES
  : ['Thuốc kê đơn', 'Thuốc không kê đơn', 'Thực phẩm chức năng', 'Dược mỹ phẩm', 'Thiết bị và vật tư y tế', 'Hàng tiêu dùng', 'Khác'];
const TOKEN_KEY = 'antin-seller-token-v1';

const state = {
  token: '',
  admin: null,
  view: 'products',
  baseProducts: [],
  sheetPrices: {},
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
  // Orders cache
  orders: null,
  // MISA & 2-Warehouse Stock Rule (Kho Đà Nẵng = MISA - BD; Tổng = ĐN + BD < 10 => out_of_stock)
  bdStocks: {},
  bdStocksUpdatedAt: null,
  minTotalStock: 10,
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
  bannersUpdatedAt: null,
  bannersDirty: false,
  // Direct Google Drive Data sàn Sync
  sheetSync: null,
  sheetWebhookSecret: '',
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
  if (/^https?:\/\//i.test(raw)) return raw;
  if (raw.startsWith('/media/')) return API_BASE + raw;
  if (raw.startsWith('images/')) return `${STOREFRONT_URL}/${raw}`;
  return raw;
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
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    credentials: 'omit',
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
  state.token = token;
  try { localStorage.setItem(TOKEN_KEY, token); } catch {}
}

function clearSession() {
  state.token = '';
  state.admin = null;
  try { localStorage.removeItem(TOKEN_KEY); } catch {}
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
      availability: (over && (over.mode === 'custom' || over.stockMode === 'manual') && over.availability)
        ? over.availability : (base.availability || 'unknown'),
      warehouses: over?.warehouses || null,
      baseWarehouses: base.warehouses || null,
      bdStockOverride: over?.bdStockOverride ?? null,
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
      sourceLabel: over ? 'Ghi đè thủ công' : 'Theo Sheet',
      priceMode: over?.priceMode || 'auto',
      stockMode: over?.stockMode || 'auto',
      sheetPrice,
      resolvedPrice: (over && (over.mode === 'custom' || over.priceMode === 'manual'))
        ? (over.price || 'Liên hệ') : sheetPrice,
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
      availability: over.availability || 'in_stock',
      warehouses: over.warehouses || null,
      baseWarehouses: null,
      bdStockOverride: over.bdStockOverride ?? null,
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
      stockMode: 'manual',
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
  if ($('pickerMisaCount')) $('pickerMisaCount').textContent = state.misaItems.length;
  const mismatchEl = $('navMismatchCount');
  if (mismatchEl) {
    const mismatchCount = state.misaLoaded ? getRuleMismatchedProducts().length : 0;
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

async function loadBootstrap({silent = false} = {}) {
  if (!silent) $('globalLoading').hidden = false;
  try {
    const [boot, statusRes] = await Promise.all([
      apiPost('/seller/bootstrap', {includeCatalogue: true}),
      fetch(`${STOREFRONT_URL}/data/catalogue-status.json?t=${Date.now()}`, {cache: 'no-store'}).then(r => r.ok ? r.json() : null).catch(() => null),
    ]);
    state.admin = boot.admin;
    state.baseProducts = Array.isArray(boot.baseProducts) ? boot.baseProducts : [];
    state.sheetPrices = boot.sheetPrices || {};
    state.bdStocks = boot.bdStocks || {};
    state.bdStocksUpdatedAt = boot.bdStocksUpdatedAt || null;
    state.minTotalStock = Number.isInteger(boot.minTotalStock) && boot.minTotalStock > 0 ? boot.minTotalStock : 10;
    state.sheetSync = boot.sheetSync || null;
    state.overrides = boot.overrides || {};
    state.drafts = boot.drafts || [];
    state.poolCount = boot.poolCount || 0;
    state.banners = Array.isArray(boot.banners) ? boot.banners : [];
    state.bannersUpdatedAt = boot.bannersUpdatedAt || null;
    state.bannersDirty = false;
    state.overlayVersion = boot.overlayVersion || 0;
    state.overlayUpdatedAt = boot.overlayUpdatedAt || null;
    state.pricesUpdatedAt = boot.pricesUpdatedAt || null;
    state.sheetSyncStatus = statusRes;

    $('adminDisplayName').textContent = state.admin?.name || 'An Tín Pharma';
    rebuildProducts();
    renderCurrentView();
    if (boot.catalogueError) toast(`Cảnh báo: ${boot.catalogueError}`, 'err');
    // Load MISA full inventory in background so the "Kho MISA" tab count & stock hints are ready immediately.
    void loadMisaInventory({refresh: false, silent: true});
  } catch (err) {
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
    renderCurrentView();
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
  const misa = misaInfo ? Math.max(0, Math.round(Number(misaInfo.stock) || 0)) : 0;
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
    hasMisa: Boolean(misaInfo),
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
  const loaded = state.misaLoaded || st.hasBd;
  if (!loaded) return '<span class="muted-sm">Đang tải tồn…</span>';
  const low = !st.inStockByRule;
  const mismatch = p.visible && p.sellState !== st.ruleState;
  const dnPct = st.total > 0 ? Math.round((st.daNang / st.total) * 100) : 0;
  const bdPct = st.total > 0 ? Math.max(0, 100 - dnPct) : 0;
  const formulaTip = `MISA tổng: ${st.misa.toLocaleString('vi-VN')} − Sàn BD: ${st.bd.toLocaleString('vi-VN')} ⇒ Kho Đà Nẵng: ${st.daNang.toLocaleString('vi-VN')}`;
  return `<div class="stock-combo" title="${esc(formulaTip)}">
    <div class="stock-total-row">
      <span class="stock-total-num ${low ? 'is-low' : ''}">${st.total.toLocaleString('vi-VN')}</span>
      <span class="stock-rule-tag ${low ? 'is-low' : ''}">${low ? `< ${st.threshold} · Hết` : 'Còn hàng'}</span>
      ${st.misaLag ? `<span class="stock-lag-tag" title="Tồn MISA (${st.misa}) đang nhỏ hơn tồn sàn BD (${st.bd}) — kiểm tra đồng bộ MISA">MISA&lt;BD</span>` : ''}
      ${mismatch ? `<span class="stock-mismatch-tag" title="Trạng thái trên web đang khác quy tắc tồn 2 kho < ${st.threshold}">≠ Rule</span>` : ''}
    </div>
    ${showBar && st.total > 0 ? `<div class="stock-ratio-bar" title="Tỷ lệ Kho Đà Nẵng ${dnPct}% · Kho BD ${bdPct}%"><span class="stock-ratio-dn" style="width:${dnPct}%"></span><span class="stock-ratio-bd" style="width:${bdPct}%"></span></div>` : ''}
    <div class="stock-split-chips">
      <span class="stock-chip stock-chip-dn ${st.daNang === 0 ? 'is-zero' : ''}">Đà Nẵng: <b>${st.daNang.toLocaleString('vi-VN')}</b></span>
      <span class="stock-chip stock-chip-bd ${st.bd === 0 ? 'is-zero' : ''}">BD: <b>${st.bd.toLocaleString('vi-VN')}</b></span>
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
  orders: ['Trang chủ', 'Đơn hàng website'],
  settings: ['Trang chủ', 'Cài đặt & Đồng bộ'],
};

function setView(view, {customCrumb} = {}) {
  state.view = view;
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
  else if (state.view === 'drafts') renderDrafts();
  else if (state.view === 'orders') void loadAndRenderOrders();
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
  const managed = state.products.filter(p => p.source !== 'sheet').length;
  const noPrice = state.products.filter(p => p.visible && p.resolvedPrice === 'Liên hệ').length;

  $('dashboardKpis').innerHTML = [
    {label: 'Tổng danh mục', value: total, sub: `${noPrice} mã chưa có giá`, cls: '', tab: 'all'},
    {label: 'Đang bán', value: selling, sub: 'Khách đặt hàng được', cls: 'kpi-green', tab: 'in_stock'},
    {label: 'Tạm hết hàng', value: outOfStock, sub: 'Hiện nhãn Hết hàng', cls: 'kpi-amber', tab: 'out_of_stock'},
    {label: 'Ngưng bán (Đã ẩn)', value: hiddenCount, sub: 'Không hiện trên web', cls: 'kpi-slate', tab: 'hidden'},
    {label: 'Tự thêm & Ghi đè', value: managed, sub: 'Bảo vệ khỏi Sheet sync', cls: 'kpi-brand', tab: 'managed'},
    {label: 'Danh mục kho MISA', value: state.misaItems.length, sub: `${state.misaItems.filter(i => i.stock > 0).length.toLocaleString('vi-VN')} mã còn tồn`, cls: 'kpi-blue', tab: 'misa'},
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
    <div class="sync-row"><span>Website công khai</span><strong><a href="${esc(STOREFRONT_URL)}" target="_blank" rel="noopener noreferrer" style="color:var(--brand)">antinpharma.vn ↗</a></strong></div>
    <div class="sync-row"><span>Đồng bộ Sheet gần nhất</span><strong>${esc(s?.checkedAt ? formatDateTime(s.checkedAt) : 'Chưa đọc được')}</strong></div>
    <div class="sync-row"><span>Nhãn nguồn Data sàn</span><strong>${esc(s?.sourceLabel || 'Không rõ')}</strong></div>
    <div class="sync-row"><span>Bảng giá riêng tư (Worker)</span><strong>${esc(formatDateTime(state.pricesUpdatedAt))}</strong></div>
    <div class="sync-row"><span>Lớp ghi đè Seller Center</span><strong>v${state.overlayVersion} · ${esc(formatDateTime(state.overlayUpdatedAt))}</strong></div>
    <div class="sync-row"><span>Kho MISA AMIS</span><strong>${state.misaLoaded ? `${state.misaItems.length.toLocaleString('vi-VN')} mã · ${esc(state.misaUpdatedAt || 'Đã tải')}` : 'Đang tải…'}</strong></div>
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
  return `<div class="prod-thumb"><img src="${esc(src)}" alt="" loading="lazy"></div>`;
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

function statusBadge(p) {
  if (p.sellState === 'hidden') return '<span class="pill pill-slate">Ngưng bán</span>';
  if (p.sellState === 'out_of_stock') return '<span class="pill pill-amber">Tạm hết hàng</span>';
  return '<span class="pill pill-green">Đang bán</span>';
}

function isMissingInfo(p) {
  return !p.image || !p.active || p.active === 'Đang cập nhật' || !p.indication || p.indication === 'Đang cập nhật';
}

function matchesBaseFilters(p) {
  if (state.category !== 'all' && p.category !== state.category) return false;
  if (state.source !== 'all' && p.source !== state.source) return false;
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
  if (tab === 'no_price') return p.visible && p.resolvedPrice === 'Liên hệ';
  if (tab === 'missing_info') return isMissingInfo(p);
  if (tab === 'managed') return p.source !== 'sheet';
  return true;
}

function renderProductList() {
  const baseMatched = state.products.filter(matchesBaseFilters);
  const tabDefs = [
    ['all', 'Tất cả'],
    ['in_stock', 'Đang bán'],
    ['out_of_stock', 'Tạm hết hàng'],
    ['hidden', 'Ngưng bán (Đã ẩn)'],
    ['no_price', 'Thiếu giá (Liên hệ)'],
    ['missing_info', 'Thiếu ảnh / mô tả'],
    ['managed', 'Tự thêm & Ghi đè'],
    ['misa', 'Kho MISA'],
  ];

  const misaSearchMatched = getMisaSearchMatched();
  $('productStatusTabs').innerHTML = tabDefs.map(([id, label]) => {
    const isMisa = id === 'misa';
    const count = isMisa
      ? (state.misaLoaded ? misaSearchMatched.length : (state.misaLoading ? '…' : 0))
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
    renderMisaTable(misaSearchMatched);
    return;
  }

  $('productTableHead').innerHTML = `<tr>
    <th class="col-check"><input id="selectAllRows" type="checkbox" aria-label="Chọn tất cả trang này"></th>
    <th class="col-stt">STT</th>
    <th class="col-product">Tên sản phẩm - Quy cách</th>
    <th class="col-category">Danh mục &amp; Nhóm</th>
    <th class="col-price">Giá bán (VNĐ)</th>
    <th class="col-stock">Tồn 2 kho (Đà Nẵng · BD)</th>
    <th class="col-status">Trạng thái bán</th>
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
      const priceDiffHint = p.inSheet && p.priceMode === 'manual' && p.sheetPrice && p.sheetPrice !== p.resolvedPrice
        ? `<span class="sheet-ref-hint">Sheet: ${esc(p.sheetPrice)}</span>` : '';
      const priceCellHtml = isEditingPrice
        ? `<div class="price-inline-edit">
             <input type="text" data-inline-price-input="${esc(p.productId)}" value="${esc(p.resolvedPrice === 'Liên hệ' ? '' : p.resolvedPrice.replace(/[.đ\s]/g, ''))}" placeholder="VNĐ hoặc trống">
             <button type="button" class="btn btn-primary btn-sm" data-save-inline-price="${esc(p.productId)}">Lưu</button>
             <button type="button" class="btn btn-ghost btn-sm" data-cancel-inline-price>✕</button>
           </div>`
        : `<div class="price-cell">
             <button type="button" class="price-btn ${p.resolvedPrice === 'Liên hệ' ? 'is-contact' : ''}" data-edit-inline-price="${esc(p.productId)}" title="Bấm để sửa giá nhanh">
               <span>${esc(p.resolvedPrice)}</span>
               <span style="font-size:11px;opacity:.6">✎</span>
             </button>
             ${priceDiffHint}
           </div>`;

      const resetTitle = p.source === 'custom' ? 'Xóa vĩnh viễn sản phẩm tự thêm' : 'Khôi phục về dữ liệu Google Sheet';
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
          <select class="status-select st-${p.sellState}" data-quick-status="${esc(p.productId)}" aria-label="Đổi trạng thái ${esc(p.name)}">
            <option value="in_stock" ${p.sellState === 'in_stock' ? 'selected' : ''}>Đang bán</option>
            <option value="out_of_stock" ${p.sellState === 'out_of_stock' ? 'selected' : ''}>Tạm hết hàng</option>
            <option value="hidden" ${p.sellState === 'hidden' ? 'selected' : ''}>Ngưng bán (Ẩn)</option>
          </select>
        </td>
        <td class="col-actions">
          <div class="row-actions">
            <button type="button" class="btn-edit-pill" data-edit-id="${esc(p.productId)}" title="Chỉnh sửa tay hoặc ghi đè tùy ý tất cả thông tin sản phẩm">✎ Chỉnh / Ghi đè</button>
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
        : `${onWeb.sellState !== 'in_stock' && getStockInfo(code).inStockByRule ? `<button type="button" class="btn btn-primary btn-sm" data-misa-reopen="${esc(code)}">Mở bán</button>` : ''}
           <button type="button" class="btn-edit-pill" data-edit-id="${esc(code)}">✎ Chỉnh / Ghi đè</button>`;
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
            <span class="stock-chip stock-chip-dn ${getStockInfo(code).daNang === 0 ? 'is-zero' : ''}">ĐN: <b>${getStockInfo(code).daNang.toLocaleString('vi-VN')}</b></span>
            <span class="stock-chip stock-chip-bd ${getStockInfo(code).bd === 0 ? 'is-zero' : ''}">BD: <b>${getStockInfo(code).bd.toLocaleString('vi-VN')}</b></span>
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

async function saveQuickStatus(productId, nextState) {
  const p = state.productMap.get(productId);
  if (!p) return;
  const payload = {
    productId,
    mode: p.inSheet ? 'override' : 'custom',
    visible: nextState !== 'hidden',
    stockMode: 'manual',
    availability: nextState === 'hidden' ? 'out_of_stock' : nextState,
  };
  if (!p.inSheet) payload.name = p.name;
  try {
    const res = await apiPost('/seller/product/save', payload);
    state.overrides[productId] = res.item;
    state.overlayVersion = res.overlayVersion;
    state.overlayUpdatedAt = res.overlayUpdatedAt;
    rebuildProducts();
    renderProductList();
    const label = nextState === 'hidden' ? 'Ngưng bán (Đã ẩn)' : nextState === 'out_of_stock' ? 'Tạm hết hàng' : 'Đang bán';
    toast(`Đã đổi "${p.name}" → ${label} (đã cập nhật lên web).`);
  } catch (err) {
    toast(err.message, 'err');
    renderProductList();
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

function updatePricePreview() {
  if ($('fContactPrice').checked) {
    $('fPrice').disabled = true;
    $('pricePreview').textContent = 'Hiển thị: Liên hệ';
    return;
  }
  $('fPrice').disabled = false;
  $('pricePreview').textContent = parsePricePreview($('fPrice').value);
}

function updateEditorSaveLabel() {
  const syncChecked = $('fSyncToSheet')?.checked;
  const isSheet = $('editMode').value === 'override';
  const ctrlMode = document.querySelector('input[name="editControlMode"]:checked')?.value || 'manual';
  if (syncChecked) {
    $('editorSaveBtn').textContent = isSheet ? '☁ Lưu & Ghi đè lên Data sàn' : '☁ Lưu & Ghi vào Data sàn';
  } else if (isSheet) {
    $('editorSaveBtn').textContent = ctrlMode === 'auto' ? '✓ Lưu (Tự động theo Sheet)' : '✓ Lưu ghi đè (trên web)';
  } else {
    $('editorSaveBtn').textContent = '✓ Lưu & Đăng bán';
  }
}

function applyControlModeUi() {
  const isSheet = $('editMode').value === 'override';
  const ctrlMode = document.querySelector('input[name="editControlMode"]:checked')?.value || 'manual';
  $('syncControlBox').hidden = !isSheet || ctrlMode !== 'manual';
  if (isSheet && ctrlMode === 'auto') {
    $('fManualPrice').checked = false;
    $('fManualStock').checked = false;
    $('fWhDn').value = 'auto';
    $('fWhBd').value = 'auto';
  } else if (isSheet && ctrlMode === 'manual') {
    if (!$('fManualPrice').checked && !$('fManualStock').checked) {
      $('fManualPrice').checked = true;
      $('fManualStock').checked = true;
    }
  }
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

  // Status
  let sellState = 'in_stock';
  if (fromPool) {
    sellState = data.availability === 'out_of_stock' ? 'out_of_stock' : 'in_stock';
  } else if (webProd) {
    sellState = webProd.sellState;
  } else if (draft) {
    sellState = draft.visible === false ? 'hidden' : draft.availability === 'out_of_stock' ? 'out_of_stock' : 'in_stock';
  }
  document.querySelectorAll('input[name="sellState"]').forEach(r => { r.checked = r.value === sellState; });

  // Price
  const rawPrice = webProd
    ? webProd.resolvedPrice
    : (data.sellPrice || data.price || '');
  const isContact = rawPrice === 'Liên hệ';
  $('fContactPrice').checked = isContact;
  $('fPrice').value = isContact ? '' : String(rawPrice).replace(/[.đ\s]/g, '');
  updatePricePreview();

  // Sheet sync & manual override controls (available for ALL products)
  const isSheetProd = Boolean(webProd?.inSheet);
  $('controlModeAutoCard').hidden = !isSheetProd;
  const startManual = !isSheetProd || webProd.source === 'override' || fromPool;
  document.querySelectorAll('input[name="editControlMode"]').forEach(r => {
    r.checked = r.value === (startManual ? 'manual' : 'auto');
  });
  $('syncControlBox').hidden = !isSheetProd || !startManual;
  if (isSheetProd) {
    $('fManualPrice').checked = webProd.priceMode === 'manual' || fromPool || startManual;
    $('fManualStock').checked = webProd.stockMode === 'manual' || fromPool || startManual;
    $('sheetPriceCompare').hidden = false;
    $('sheetPriceCompare').textContent = `Giá tự động từ Google Sheet (Data sàn): ${webProd.sheetPrice || 'Liên hệ'}`;
  } else {
    $('sheetPriceCompare').hidden = true;
  }

  // 2-warehouse manual override selectors
  const wh = webProd?.warehouses || data.warehouses || {};
  $('fWhDn').value = wh?.dn === 'in_stock' || wh?.dn === 'out_of_stock' ? wh.dn : 'auto';
  $('fWhBd').value = wh?.bd === 'in_stock' || wh?.bd === 'out_of_stock' ? wh.bd : 'auto';

  // Drive Data san sync controls
  const stInfo = data.productId ? getStockInfo(data.productId) : {bd: 0};
  $('fSyncToSheet').checked = !isSheetProd && state.sheetSync?.autoSyncCustom !== false;
  $('fSyncToSheetLabel').innerHTML = isSheetProd
    ? 'Ghi đè trực tiếp các thay đổi này ngược vào Google Drive <strong>Data sàn</strong> (tab <code>TuThem_GhiDe</code>) &amp; <strong>Backup 1</strong> khi lưu'
    : 'Tự động ghi đầy đủ sản phẩm tự thêm vào Google Drive <strong>Data sàn</strong> (tab <code>TuThem_GhiDe</code>) &amp; <strong>Backup 1</strong> (Hoạt chất, Chỉ định, Ảnh) khi lưu';
  $('fBdStockOverride').value = (webProd?.bdStockOverride !== null && webProd?.bdStockOverride !== undefined) ? String(webProd.bdStockOverride) : '';
  $('fBdStockOverride').placeholder = `Hiện tại trên Data sàn: ${stInfo.bd ?? 0}`;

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
    syncChip.textContent = 'Đang có trên Data sàn (tích ô dưới để ghi đè vào Drive)';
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
    $('editorHeading').textContent = `Chỉnh sửa / Ghi đè — #${webProd.productId}`;
    $('editorSubheading').textContent = webProd.inSheet
      ? 'Bạn có thể tự chỉnh tay hoặc ghi đè tùy ý mọi thông tin trên web, và tùy chọn ghi ngược lên Google Drive Data sàn.'
      : 'Sản phẩm tự thêm qua Seller Center — tự động cập nhật đầy đủ vào Google Drive Data sàn khi lưu.';
    $('editorResetBtn').hidden = webProd.source === 'sheet';
    $('editorResetBtn').textContent = webProd.inSheet ? '↺ Khôi phục theo Sheet' : '🗑 Xóa sản phẩm';
  } else {
    $('editorHeading').textContent = fromPool ? 'Đăng bán sản phẩm từ kho có sẵn' : 'Thêm sản phẩm mới';
    $('editorSubheading').textContent = fromPool
      ? 'Đã tự điền thông tin từ sản phẩm có sẵn. Kiểm tra lại rồi bấm Lưu để đăng lên web & cập nhật vào Data sàn.'
      : 'Điền thông tin sản phẩm mới — tự động đăng lên web và ghi đầy đủ vào Google Drive Data sàn.';
    $('editorResetBtn').hidden = true;
  }
  updateEditorSaveLabel();

  setView('editor', {
    customCrumb: ['Trang chủ', 'Sản phẩm', webProd ? `Chỉnh / Ghi đè #${webProd.productId}` : 'Thêm sản phẩm'],
  });
  if (fromPool) {
    setTimeout(() => { $('fPrice').focus(); $('fPrice').select(); }, 80);
  }
}

function collectEditorPayload() {
  const productId = $('fProductId').value.trim();
  const mode = $('editMode').value === 'override' ? 'override' : 'custom';
  const ctrlMode = document.querySelector('input[name="editControlMode"]:checked')?.value || 'manual';
  const sellState = document.querySelector('input[name="sellState"]:checked')?.value || 'in_stock';
  const visible = sellState !== 'hidden';
  const availability = sellState === 'hidden' ? 'out_of_stock' : sellState;
  const isContact = $('fContactPrice').checked;
  const priceRaw = isContact ? 'Liên hệ' : $('fPrice').value.trim();
  const isSheetProd = mode === 'override';
  const priceMode = isSheetProd ? (ctrlMode === 'manual' && $('fManualPrice').checked ? 'manual' : 'auto') : 'manual';
  const stockMode = isSheetProd ? (ctrlMode === 'manual' && $('fManualStock').checked ? 'manual' : 'auto') : 'manual';
  const whDn = $('fWhDn').value || 'auto';
  const whBd = $('fWhBd').value || 'auto';
  const warehouses = (whDn === 'auto' && whBd === 'auto') ? null : {dn: whDn, bd: whBd};
  const bdRaw = $('fBdStockOverride').value.trim();
  const bdStockOverride = bdRaw === '' ? null : Number(bdRaw);
  const departments = [...document.querySelectorAll('#fDepartments input[name="dept"]:checked')].map(cb => cb.value);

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
    availability,
    warehouses,
    bdStockOverride,
    stockMode,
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
        const payload = {
          productId: raw.productId,
          mode,
          visible: raw.visible,
          stockMode: mode === 'custom' || lockManual ? 'manual' : 'auto',
          availability: raw.availability,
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
    {label: 'Kho Đà Nẵng (MISA − BD)', value: sumDaNang, sub: `${allRows.filter(r => r.daNang > 0).length} mã còn hàng tại ĐN`, cls: 'kpi-blue', filter: 'has_dn'},
    {label: 'Kho BD (Sàn Miền Nam)', value: sumBd, sub: `${allRows.filter(r => r.bd > 0).length} mã còn hàng tại BD`, cls: 'kpi-brand', filter: 'has_bd'},
    {label: 'Còn hàng nhờ Kho ĐN', value: savedRows.length, sub: `BD < ${state.minTotalStock} nhưng Kho ĐN bù đủ`, cls: '', filter: 'saved_by_dn'},
  ].map(k => `
    <button type="button" class="kpi-card ${k.cls}" data-report-filter="${k.filter}">
      <span class="kpi-label">${esc(k.label)}</span>
      <strong class="kpi-value">${k.value.toLocaleString('vi-VN')}</strong>
      <span class="kpi-sub">${esc(k.sub)}</span>
    </button>
  `).join('');

  const applyBtn = $('reportApplyRuleBtn');
  applyBtn.textContent = mismatchRows.length
    ? `⚡ Áp dụng Rule (< ${state.minTotalStock}) cho ${mismatchRows.length} mã lệch`
    : `✓ Đã khớp Rule (< ${state.minTotalStock})`;
  applyBtn.disabled = !state.misaLoaded || mismatchRows.length === 0;

  const searched = buildStockReportRows();
  const pills = [
    ['all', 'Tất cả SP web'],
    ['in_stock', `Còn hàng (≥ ${state.minTotalStock})`],
    ['out_of_stock', `Hết hàng (< ${state.minTotalStock})`],
    ['low_1_9', `Cận ngưỡng (1–${state.minTotalStock - 1})`],
    ['has_dn', 'Có hàng Kho ĐN'],
    ['has_bd', 'Có hàng Kho BD'],
    ['saved_by_dn', 'Còn nhờ Kho ĐN'],
    ['misa_lag', 'Lệch MISA < BD'],
    ['mismatch', 'Lệch web ≠ Rule'],
  ];
  $('reportFilterPills').innerHTML = pills.map(([id, label]) => {
    const cnt = searched.filter(r => matchesReportFilter(r, id)).length;
    return `<button type="button" class="misa-pill ${state.reportFilter === id ? 'active' : ''}" data-report-filter="${id}">
      <span>${esc(label)}</span><b>(${cnt.toLocaleString('vi-VN')})</b>
    </button>`;
  }).join('');

  $('reportSyncMeta').textContent = `MISA: ${state.misaUpdatedAt || '…'} · BD: ${formatDateTime(state.bdStocksUpdatedAt)}`;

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
      const fixBtn = row.mismatch
        ? `<button type="button" class="btn btn-primary btn-sm" data-report-fix="${esc(p.productId)}" data-target-state="${row.ruleState}">Đặt ${row.inStockByRule ? 'Đang bán' : 'Hết hàng'}</button>
           <button type="button" class="btn-edit-pill" data-edit-id="${esc(p.productId)}">✎ Chỉnh / Ghi đè</button>`
        : `<button type="button" class="btn-edit-pill" data-edit-id="${esc(p.productId)}">✎ Chỉnh / Ghi đè</button>`;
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
              </div>
            </div>
          </div>
        </td>
        <td class="num-cell ${row.misa > 0 ? 'is-misa' : 'is-zero'}">${row.misa.toLocaleString('vi-VN')}</td>
        <td class="num-cell ${row.daNang > 0 ? 'is-dn' : 'is-zero'}" title="MISA (${row.misa}) − BD (${row.bd})">${row.daNang.toLocaleString('vi-VN')}${row.misaLag ? '<div class="muted-sm" style="color:#b91c1c">MISA &lt; BD</div>' : ''}</td>
        <td class="num-cell ${row.bd > 0 ? 'is-bd' : 'is-zero'}">${row.bd.toLocaleString('vi-VN')}</td>
        <td>${stockComboHtml(p, {showBar: true})}</td>
        <td>${rulePill}</td>
        <td>${statusBadge(p)}</td>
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
function resetBannerForm() {
  $('bnEditIdx').value = '-1';
  $('bannerEditorHeading').textContent = 'Thêm banner quảng cáo hãng dược';
  $('bnApplyItemBtn').textContent = 'Thêm vào danh sách banner';
  $('bannerEditorForm').reset();
  $('bnActive').checked = true;
  $('bnTheme').value = 'teal';
  $('bnLinkType').value = 'brand';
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
  $('bnLinkValue').value = b.linkValue || '';
  $('bnImageUrl').value = b.image || '';
  $('bnClearImage').hidden = !b.image;
  $('bnActive').checked = b.active !== false;
  $('bnUploadStatus').textContent = '';
  $('bannerEditorCard').scrollIntoView({behavior: 'smooth', block: 'nearest'});
}

function renderBannersView() {
  $('bannerListCount').textContent = state.banners.length;
  $('bannerSavedMeta').textContent = state.bannersDirty
    ? '● Có thay đổi chưa xuất bản'
    : (state.bannersUpdatedAt ? `Xuất bản: ${formatDateTime(state.bannersUpdatedAt)}` : 'Đang dùng banner mặc định');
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
    const res = await apiPost('/seller/banners/save', {banners: state.banners});
    state.banners = res.banners || [];
    state.bannersUpdatedAt = res.bannersUpdatedAt || null;
    state.overlayVersion = res.overlayVersion;
    state.overlayUpdatedAt = res.overlayUpdatedAt;
    state.bannersDirty = false;
    updateSidebarBadges();
    renderBannersView();
    toast(`Đã xuất bản ${state.banners.length} banner quảng cáo hãng dược lên antinpharma.vn!`);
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
// ============================================================
async function loadAndRenderOrders(force = false) {
  const box = $('ordersContainer');
  if (!state.orders || force) {
    box.innerHTML = '<div class="empty-state">Đang tải danh sách đơn hàng…</div>';
    try {
      const res = await apiPost('/seller/orders', {limit: 60});
      state.orders = res.orders || [];
    } catch (err) {
      box.innerHTML = `<div class="empty-state"><strong>Không tải được đơn hàng</strong>${esc(err.message)}</div>`;
      return;
    }
  }
  if (!state.orders.length) {
    box.innerHTML = '<div class="empty-state"><strong>Chưa có đơn hàng nào được ghi nhận</strong>Các yêu cầu đặt hàng khách gửi qua website sẽ tự động xuất hiện tại đây.</div>';
    return;
  }
  box.innerHTML = state.orders.map(order => {
    const items = Array.isArray(order.items) ? order.items : [];
    const total = items.reduce((sum, it) => sum + (Number.isFinite(it.price) ? it.price * it.quantity : 0), 0);
    const unknown = items.filter(it => !Number.isFinite(it.price)).length;
    const pill = order.status === 'sent'
      ? '<span class="pill pill-green">Đã gửi Zalo</span>'
      : order.status === 'uncertain'
        ? '<span class="pill pill-amber">Chưa rõ kết quả</span>'
        : '<span class="pill pill-slate">Đang xử lý</span>';
    return `<div class="order-card">
      <div class="order-card-head">
        <div>
          <strong>Đơn #${esc(String(order.requestId || '').slice(0, 8).toUpperCase())}</strong>
          <span class="muted-sm"> · ${esc(formatDateTime(order.createdAt))} · Mã khách: ${esc(order.accountId || '—')}</span>
        </div>
        <div class="row-actions">
          <strong>${unknown === items.length ? 'Liên hệ' : total.toLocaleString('vi-VN') + 'đ'}</strong>
          ${pill}
        </div>
      </div>
      <ul class="order-items-mini">
        ${items.map(it => `<li>${esc(it.name || it.productId)} (Mã ${esc(it.productId)}) × <strong>${it.quantity}</strong> — ${Number.isFinite(it.price) ? (it.price * it.quantity).toLocaleString('vi-VN') + 'đ' : 'Liên hệ'}</li>`).join('')}
      </ul>
    </div>`;
  }).join('');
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
      setView('products');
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

    const misaReopenBtn = e.target.closest('[data-misa-reopen]');
    if (misaReopenBtn) {
      await saveQuickStatus(misaReopenBtn.dataset.misaReopen, 'in_stock');
      return;
    }

    const reportFilterBtn = e.target.closest('[data-report-filter]');
    if (reportFilterBtn) {
      state.reportFilter = reportFilterBtn.dataset.reportFilter;
      state.reportPage = 1;
      renderStockReport();
      return;
    }

    const reportFixBtn = e.target.closest('[data-report-fix]');
    if (reportFixBtn) {
      await saveQuickStatus(reportFixBtn.dataset.reportFix, reportFixBtn.dataset.targetState);
      renderStockReport();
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
    const sel = e.target.closest('[data-quick-status]');
    if (sel) {
      await saveQuickStatus(sel.dataset.quickStatus, sel.value);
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
          stockMode: 'manual',
          availability: st.inStockByRule ? 'in_stock' : 'out_of_stock',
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

  // Search & filters
  $('productSearch').addEventListener('input', e => {
    state.search = e.target.value;
    $('clearProductSearch').hidden = !state.search;
    state.page = 1;
    renderProductList();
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
    await Promise.all([loadBootstrap(), loadMisaInventory({refresh: true, silent: true})]);
    toast('Đã làm mới danh mục website và kho MISA.');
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
  $('reportSearch').addEventListener('input', e => { state.reportSearch = e.target.value; state.reportPage = 1; renderStockReport(); });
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
  $('reportApplyRuleBtn').addEventListener('click', async () => {
    const mismatched = getRuleMismatchedProducts();
    if (!mismatched.length) { toast('Tất cả sản phẩm đã khớp quy tắc tồn kho.'); return; }
    const ok = confirm(`Cập nhật trạng thái Còn hàng / Hết hàng theo quy tắc 2 kho (Kho Đà Nẵng + Kho BD < ${state.minTotalStock} ⇒ Hết hàng) cho ${mismatched.length} sản phẩm lên antinpharma.vn?`);
    if (!ok) return;
    const btn = $('reportApplyRuleBtn');
    btn.disabled = true;
    try {
      const batch = mismatched.map(p => {
        const st = getStockInfo(p.productId);
        return {
          productId: p.productId,
          mode: p.inSheet ? 'override' : 'custom',
          ...(p.inSheet ? {} : {name: p.name}),
          visible: true,
          stockMode: 'manual',
          availability: st.ruleState,
        };
      });
      let done = 0;
      for (let i = 0; i < batch.length; i += 200) {
        const res = await apiPost('/seller/product/bulk', {action: 'upsert_batch', items: batch.slice(i, i + 200)});
        for (const saved of res.items || []) state.overrides[saved.productId] = saved;
        state.overlayVersion = res.overlayVersion;
        state.overlayUpdatedAt = res.overlayUpdatedAt;
        done += res.count || 0;
      }
      rebuildProducts();
      renderStockReport();
      toast(`Đã đồng bộ trạng thái cho ${done} sản phẩm theo Rule tồn 2 kho (< ${state.minTotalStock})!`);
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      btn.disabled = false;
    }
  });

  // Pharma brand banner manager events
  $('addBannerBtn').addEventListener('click', () => { resetBannerForm(); $('bnBrand').focus(); });
  $('resetBannerFormBtn').addEventListener('click', resetBannerForm);
  $('saveBannersBtn').addEventListener('click', () => void saveBannersToServer());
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
  $('bannerEditorForm').addEventListener('submit', e => {
    e.preventDefault();
    const editIdx = Number($('bnEditIdx').value);
    const brand = $('bnBrand').value.trim();
    const title = $('bnTitle').value.trim();
    const image = $('bnImageUrl').value.trim();
    const linkType = $('bnLinkType').value;
    const linkValue = $('bnLinkValue').value.trim() || (linkType === 'brand' ? brand : '');
    if (!title && !image) { toast('Vui lòng nhập tiêu đề hoặc chọn ảnh banner.', 'err'); return; }
    if (linkType === 'url' && !/^https:\/\//i.test(linkValue)) { toast('Đường dẫn đích phải bắt đầu bằng https://', 'err'); return; }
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
      toast('Đã cập nhật banner trong danh sách — bấm "Lưu & Xuất bản lên web" để áp dụng.');
    } else {
      if (state.banners.length >= 12) { toast('Tối đa 12 banner quảng cáo.', 'err'); return; }
      state.banners.push(entry);
      toast('Đã thêm banner vào danh sách — bấm "Lưu & Xuất bản lên web" để áp dụng.');
    }
    state.bannersDirty = true;
    resetBannerForm();
    updateSidebarBadges();
    renderBannersView();
  });

  // Editor interactions
  const activateManualOverride = () => {
    if ($('editMode').value === 'override') {
      const manualRadio = document.querySelector('input[name="editControlMode"][value="manual"]');
      if (manualRadio && !manualRadio.checked) {
        manualRadio.checked = true;
        applyControlModeUi();
      }
    }
  };
  document.querySelectorAll('input[name="editControlMode"]').forEach(r => {
    r.addEventListener('change', applyControlModeUi);
  });
  $('fSyncToSheet').addEventListener('change', updateEditorSaveLabel);
  ['fName', 'fBrand', 'fCategory', 'fSpec', 'fActive', 'fIndication', 'fImageUrl', 'fGroup'].forEach(id => {
    $(id)?.addEventListener('input', activateManualOverride);
    $(id)?.addEventListener('change', activateManualOverride);
  });
  ['fWhDn', 'fWhBd'].forEach(id => {
    $(id)?.addEventListener('change', () => {
      activateManualOverride();
      if ($('editMode').value === 'override' && ($(id).value !== 'auto')) $('fManualStock').checked = true;
    });
  });

  $('generateIdBtn').addEventListener('click', () => {
    $('fProductId').value = generateNextCustomId();
    $('fName').focus();
  });
  $('fPrice').addEventListener('input', () => {
    activateManualOverride();
    if ($('editMode').value === 'override') $('fManualPrice').checked = true;
    updatePricePreview();
  });
  $('fContactPrice').addEventListener('change', () => {
    activateManualOverride();
    if ($('editMode').value === 'override') $('fManualPrice').checked = true;
    updatePricePreview();
  });
  document.querySelectorAll('input[name="sellState"]').forEach(r => {
    r.addEventListener('change', () => {
      activateManualOverride();
      if ($('editMode').value === 'override') $('fManualStock').checked = true;
    });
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
      if (payload.bdStockOverride !== null && Number.isInteger(payload.bdStockOverride)) {
        state.bdStocks[res.item.productId] = payload.bdStockOverride;
      }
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

  // Orders refresh
  $('refreshOrdersBtn').addEventListener('click', () => void loadAndRenderOrders(true));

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
async function init() {
  initClassificationSelectors();
  bindEvents();

  let savedToken = '';
  try { savedToken = localStorage.getItem(TOKEN_KEY) || ''; } catch {}
  if (!savedToken) {
    showLogin();
    return;
  }
  state.token = savedToken;
  try {
    const me = await apiPost('/seller/me', {});
    state.admin = me.admin;
    showApp();
    setView('products');
    await loadBootstrap();
  } catch {
    clearSession();
    showLogin();
  }
}

void init();
