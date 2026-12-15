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
    state.overrides = boot.overrides || {};
    state.drafts = boot.drafts || [];
    state.poolCount = boot.poolCount || 0;
    state.overlayVersion = boot.overlayVersion || 0;
    state.overlayUpdatedAt = boot.overlayUpdatedAt || null;
    state.pricesUpdatedAt = boot.pricesUpdatedAt || null;
    state.sheetSyncStatus = statusRes;

    $('adminDisplayName').textContent = state.admin?.name || 'An Tín Pharma';
    rebuildProducts();
    renderCurrentView();
    if (boot.catalogueError) toast(`Cảnh báo: ${boot.catalogueError}`, 'err');
  } catch (err) {
    toast(err.message || 'Không tải được dữ liệu Seller Center.', 'err');
  } finally {
    $('globalLoading').hidden = true;
  }
}

// ============================================================
// ROUTING & NAVIGATION
// ============================================================
const BREADCRUMBS = {
  dashboard: ['Trang chủ', 'Tổng quan'],
  products: ['Trang chủ', 'Sản phẩm', 'Danh sách sản phẩm'],
  editor: ['Trang chủ', 'Sản phẩm', 'Thêm sản phẩm'],
  import: ['Trang chủ', 'Sản phẩm', 'Nhập từ Thuocsi / Excel'],
  drafts: ['Trang chủ', 'Sản phẩm', 'Bản nháp'],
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
    {label: 'Kho tra cứu Thuocsi', value: state.poolCount, sub: 'Sẵn sàng chọn bán', cls: 'kpi-blue', jump: 'import'},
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
  ];

  $('productStatusTabs').innerHTML = tabDefs.map(([id, label]) => {
    const count = baseMatched.filter(p => matchesStatusTab(p, id)).length;
    return `<button type="button" role="tab" class="status-tab ${state.statusTab === id ? 'active' : ''}" data-status-tab="${id}" aria-selected="${state.statusTab === id}">
      <span>${esc(label)}</span><span class="tab-count">${count}</span>
    </button>`;
  }).join('');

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
        <td class="col-source">${sourceBadge(p)}</td>
        <td class="col-status">
          <select class="status-select st-${p.sellState}" data-quick-status="${esc(p.productId)}" aria-label="Đổi trạng thái ${esc(p.name)}">
            <option value="in_stock" ${p.sellState === 'in_stock' ? 'selected' : ''}>Đang bán</option>
            <option value="out_of_stock" ${p.sellState === 'out_of_stock' ? 'selected' : ''}>Tạm hết hàng</option>
            <option value="hidden" ${p.sellState === 'hidden' ? 'selected' : ''}>Ngưng bán (Ẩn)</option>
          </select>
        </td>
        <td class="col-actions">
          <div class="row-actions">
            <button type="button" class="icon-action" data-edit-id="${esc(p.productId)}" title="Chỉnh sửa chi tiết">✎</button>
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
  $('selectAllRows').checked = allChecked;
  $('selectAllRows').indeterminate = someChecked && !allChecked;
  updateBulkBar();

  if (state.inlinePriceId) {
    const inp = tbody.querySelector(`[data-inline-price-input="${CSS.escape(state.inlinePriceId)}"]`);
    if (inp) { inp.focus(); inp.select(); }
  }
}

function updateBulkBar() {
  const n = state.selectedIds.size;
  $('selectedCountBadge').hidden = n === 0;
  $('bulkActionButtons').hidden = n === 0;
  $('selectedCountBadge').textContent = `Đã chọn ${n} sản phẩm`;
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
    sellState = 'in_stock';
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

  // Sheet sync controls
  const isSheetProd = Boolean(webProd?.inSheet);
  $('syncControlBox').hidden = !isSheetProd;
  if (isSheetProd) {
    $('fManualPrice').checked = webProd.priceMode === 'manual' || fromPool;
    $('fManualStock').checked = webProd.stockMode === 'manual' || fromPool;
    $('sheetPriceCompare').hidden = false;
    $('sheetPriceCompare').textContent = `Giá tự động từ Google Sheet (Data sàn): ${webProd.sheetPrice || 'Liên hệ'}`;
  } else {
    $('sheetPriceCompare').hidden = true;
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
    $('editorHeading').textContent = `Thông tin cơ bản — #${webProd.productId}`;
    $('editorSubheading').textContent = webProd.inSheet
      ? 'Sản phẩm có trong Google Sheet. Thay đổi tại đây sẽ ưu tiên hiển thị trên antinpharma.vn.'
      : 'Sản phẩm tự thêm qua Seller Center.';
    $('editorResetBtn').hidden = webProd.source === 'sheet';
    $('editorResetBtn').textContent = webProd.inSheet ? '↺ Khôi phục theo Sheet' : '🗑 Xóa sản phẩm';
    $('editorSaveBtn').textContent = '✓ Lưu thay đổi';
  } else {
    $('editorHeading').textContent = fromPool ? 'Đăng bán sản phẩm từ kho có sẵn' : 'Thêm sản phẩm mới';
    $('editorSubheading').textContent = fromPool
      ? 'Đã tự điền thông tin từ sản phẩm có sẵn. Hãy kiểm tra giá bán rồi bấm Lưu & Đăng bán.'
      : 'Điền thông tin thuốc/sản phẩm hoặc bấm "Chọn sản phẩm có sẵn" để lấy sẵn dữ liệu.';
    $('editorResetBtn').hidden = true;
    $('editorSaveBtn').textContent = '✓ Lưu & Đăng bán';
  }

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
  const sellState = document.querySelector('input[name="sellState"]:checked')?.value || 'in_stock';
  const visible = sellState !== 'hidden';
  const availability = sellState === 'hidden' ? 'out_of_stock' : sellState;
  const isContact = $('fContactPrice').checked;
  const priceRaw = isContact ? 'Liên hệ' : $('fPrice').value.trim();
  const isSheetProd = mode === 'override';
  const priceMode = isSheetProd ? ($('fManualPrice').checked ? 'manual' : 'auto') : 'manual';
  const stockMode = isSheetProd ? ($('fManualStock').checked ? 'manual' : 'auto') : 'manual';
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
    stockMode,
    priceMode,
    price: priceMode === 'manual' ? (priceRaw || 'Liên hệ') : '',
    note: $('fNote').value.trim(),
    active: $('fActive').value.trim(),
    indication: $('fIndication').value.trim(),
    group: $('fGroup').value,
    departments,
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
    rows = state.pickerPoolItems.map(item => ({...item, _fromPool: true}));
    total = state.pickerPoolTotal;
  } else {
    const catMatches = state.products
      .filter(p => !qNorm || p.haystack.includes(qNorm))
      .map(p => ({...p, _fromPool: false}));

    if (state.pickerScope === 'catalog') {
      total = catMatches.length;
      const start = (state.pickerPage - 1) * state.pickerPageSize;
      rows = catMatches.slice(start, start + state.pickerPageSize);
    } else {
      const seen = new Set(catMatches.map(p => p.productId));
      const poolOnly = state.pickerPoolItems
        .filter(item => !seen.has(String(item.productId)))
        .map(item => ({...item, _fromPool: true}));
      const combined = [...catMatches, ...poolOnly];
      total = combined.length;
      const start = (state.pickerPage - 1) * state.pickerPageSize;
      rows = combined.slice(start, start + state.pickerPageSize);
    }
  }

  const tbody = $('pickerTableBody');
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="5"><div class="empty-state"><strong>Không tìm thấy sản phẩm nào</strong>${state.poolCount === 0 ? 'Bạn có thể nhập file Excel từ Seller Center Thuocsi ở mục “Nhập từ Thuocsi / Excel” để mở rộng kho tra cứu.' : 'Thử từ khóa khác hoặc đóng hộp thoại để tạo mới.'}</div></td></tr>`;
  } else {
    tbody.innerHTML = rows.map(item => {
      const onWeb = state.productMap.get(String(item.productId));
      const imgUrl = resolveImgUrl(item.imageThumb || item.image || onWeb?.imageThumb || onWeb?.image);
      const priceLabel = onWeb ? onWeb.resolvedPrice : (item.sellPrice || item.refPrice || 'Chưa có giá');
      const statusHtml = onWeb
        ? statusBadge(onWeb)
        : '<span class="pill pill-blue">Kho Thuocsi</span>';
      return `<tr>
        <td>
          <div class="prod-cell">
            <div class="prod-thumb">${imgUrl ? `<img src="${esc(imgUrl)}" alt="" loading="lazy">` : 'Ảnh'}</div>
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
          <button type="button" class="btn btn-primary btn-sm" data-pick-product="${esc(item.productId)}" data-pick-source="${item._fromPool ? 'pool' : 'catalog'}">CHỌN BÁN</button>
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
      const res = await apiPost('/seller/product/bulk', {action: 'upsert_batch', items: chunk});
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
// VIEW 7: SETTINGS
// ============================================================
function renderSettings() {
  $('settingsSyncDetails').innerHTML = renderSyncRows() + `
    <div class="sync-row"><span>Cơ chế bảo vệ</span><strong>Hàng tự thêm &amp; ghi đè không bị Sheet sync ghi đè</strong></div>
    <div class="sync-row"><span>Bảo mật giá bán</span><strong>Giá riêng tư chỉ trả qua Worker khi khách đăng nhập</strong></div>
  `;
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
      renderProductList();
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

  $('selectAllRows').addEventListener('change', e => {
    const checks = $('productTableBody').querySelectorAll('[data-row-check]');
    checks.forEach(cb => {
      cb.checked = e.target.checked;
      if (e.target.checked) state.selectedIds.add(cb.dataset.rowCheck);
      else state.selectedIds.delete(cb.dataset.rowCheck);
    });
    updateBulkBar();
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
    state.search = ''; state.category = 'all'; state.source = 'all'; state.statusTab = 'all'; state.page = 1;
    $('productSearch').value = ''; $('clearProductSearch').hidden = true;
    $('filterCategory').value = 'all'; $('filterSource').value = 'all';
    renderProductList();
  });
  $('productPageSize').addEventListener('change', e => { state.pageSize = Number(e.target.value) || 25; state.page = 1; renderProductList(); });
  $('prevProductPage').addEventListener('click', () => { if (state.page > 1) { state.page--; renderProductList(); } });
  $('nextProductPage').addEventListener('click', () => { state.page++; renderProductList(); });

  $('topbarRefresh').addEventListener('click', async () => {
    await loadBootstrap();
    toast('Đã làm mới dữ liệu mới nhất.');
  });

  $('exportCsvBtn').addEventListener('click', () => {
    const rows = state.products.filter(p => matchesBaseFilters(p) && matchesStatusTab(p, state.statusTab));
    const csv = exportProductsToCsv(rows);
    const blob = new Blob([csv], {type: 'text/csv;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `antin-san-pham-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`Đã xuất ${rows.length} sản phẩm ra file CSV.`);
  });

  // Editor interactions
  $('generateIdBtn').addEventListener('click', () => {
    $('fProductId').value = generateNextCustomId();
    $('fName').focus();
  });
  $('fPrice').addEventListener('input', () => {
    if ($('editMode').value === 'override') $('fManualPrice').checked = true;
    updatePricePreview();
  });
  $('fContactPrice').addEventListener('change', () => {
    if ($('editMode').value === 'override') $('fManualPrice').checked = true;
    updatePricePreview();
  });
  document.querySelectorAll('input[name="sellState"]').forEach(r => {
    r.addEventListener('change', () => {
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
      rebuildProducts();
      toast(`Đã lưu "${res.item.name || res.item.productId}" và đồng bộ lên antinpharma.vn!`);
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
