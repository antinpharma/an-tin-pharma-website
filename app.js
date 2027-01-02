if('scrollRestoration' in history){
  try{ history.scrollRestoration='manual'; }catch{}
}
function clearUrlHash(){
  if(location.hash && history.replaceState){
    try{ history.replaceState(null,'',location.pathname+location.search); }catch{}
  }
}
let userHasScrolled=false;
function markUserScrolled(){ userHasScrolled=true; }
for(const evt of ['wheel','touchstart','pointerdown']){
  window.addEventListener(evt,markUserScrolled,{once:true,passive:true});
}
window.addEventListener('keydown',event=>{
  if(['ArrowDown','ArrowUp','PageDown','PageUp','Home','End',' '].includes(event.key)){
    userHasScrolled=true;
  }
},{passive:true});
function scrollPageToTop(){
  window.scrollTo({top:0,left:0,behavior:'instant'});
}
clearUrlHash();
scrollPageToTop();
requestAnimationFrame(()=>{ if(!userHasScrolled) scrollPageToTop(); });
window.addEventListener('load',()=>{
  if(!userHasScrolled){
    clearUrlHash();
    scrollPageToTop();
  }
},{once:true});
window.addEventListener('pageshow',event=>{
  if(!event.persisted && !userHasScrolled){
    clearUrlHash();
    scrollPageToTop();
  }
});
window.addEventListener('hashchange',()=>{
  if(['#contact','#about','#top','#products'].includes(location.hash.toLowerCase())){
    clearUrlHash();
    scrollPageToTop();
  }
});

const CONFIG = window.ANTIN_CONFIG || {};

const FALLBACK_PRODUCTS = (Array.isArray(window.ANTIN_PRODUCTS) && window.ANTIN_PRODUCTS.length)
  ? window.ANTIN_PRODUCTS.map(p => ({...p}))
  : [];

let products = [...FALLBACK_PRODUCTS];
let visibleProductsCache = [];
let productByKey = new Map();
let catalogVersion = 0;
let categoryCountsCache = null;
let featuredBrandsRenderedVersion = -1;
let sidebarWarehousesKey = '';
let sidebarBrandsKey = '';
let sidebarBrandsBaseKey = '';
let sidebarBrandsBaseList = [];
let sidebarBrandsBaseCount = 0;
const megaPreviewCache = new Map();
let groupsRenderedVersion = -1;
let departmentsRenderedVersion = -1;
let lastCandidates = [];
let facetsDirty = true;
let lastOverlayBannersKey = '';
let lastOverlayItemsKey = '';
let searchDebounceTimer = null;
let suggestDebounceTimer = null;
const OVERLAY_CACHE_KEY = 'antin-overlay-v1';
const OVERLAY_CACHE_MAX_AGE = 15 * 60000;
let categories = ['Tất cả'];
let activeCategory = 'Tất cả';
let activeGroup = 'all';
let activeDepartment = 'all';
let activeBrand = 'all';
let activeWarehouse = 'all';
let inStockOnly = false;
let savedOnly = false;
let sortBy = 'default';
let brandSearchQuery = '';
let showAllBrands = false;
let megaActiveCategory = 'Tất cả';
let openFilterToggle = null;
let detailProductKey = null;
let customBanners = [];
let bannerIntervalSec = 5;
let activeAdIndex = 0;
let adAutoTimer = null;
let adPausedByHover = false;
let adTouchStartX = 0;

const GROUPS = window.ANTIN_GROUPS;
const DEPARTMENTS = window.ANTIN_DEPARTMENTS;
let CART_STORAGE_KEY = 'antin-cart-v1';
const SAVED_STORAGE_KEY = 'antin-saved-v1';
let cartAccountId = null;
const PRIVATE_PRICES = CONFIG.PRIVATE_PRICES === true;
let privatePrices = null;
let privatePricesToken = '';
let priceState = PRIVATE_PRICES ? 'locked' : 'ready';
let priceRequestSeq = 0;
const MAX_QUANTITY = 9999;
let cart = new Map();
let savedKeys = new Set();
let cartTouched = false;
let orderSending = false;
let orderSubmitted = false;
let memoryOrderAttempt = null;
const PRODUCT_BATCH_SIZE = 24;
const productSearchTerms = new WeakMap();
let matchingProducts = [];
let renderedProductCount = 0;

function stripAccents(s=''){
  return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/g,'d').replace(/Đ/g,'D');
}
function esc(s){
  return String(s??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
}
function safeImageUrl(raw){
  const v=String(raw||'').trim();
  if(!v) return '';
  if(/^images\/[A-Za-z0-9._/-]+$/.test(v) && !v.includes('..')) return v;
  if(/^\/media\/[a-f0-9]{24}\.(?:webp|jpg|png|gif|avif)$/.test(v)) return v;
  try{
    const parsed=new URL(v);
    if(parsed.protocol==='https:' && !parsed.username && !parsed.password) return parsed.href;
  }catch{}
  return '';
}
function categoryKind(category=''){
  const key=stripAccents(category).trim().toLowerCase();
  if(key==='thuoc ke don') return 'rx';
  if(key==='thuoc khong ke don') return 'otc';
  if(key==='thuc pham chuc nang') return 'supplement';
  if(key==='duoc my pham') return 'cosmetic';
  if(key==='thiet bi va vat tu y te') return 'device';
  if(key==='hang tieu dung') return 'consumer';
  return 'other';
}
function categoryIconSvg(category=''){
  const kind=categoryKind(category);
  if(kind==='rx'||kind==='otc') return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><path d="m10.5 20.5 10-10a4.95 4.95 0 1 0-7-7l-10 10a4.95 4.95 0 1 0 7 7Z"/><path d="m8.5 8.5 7 7"/></svg>';
  if(kind==='supplement') return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/></svg>';
  if(kind==='cosmetic') return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3L12 3Z"/></svg>';
  if(kind==='device') return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><path d="M4.8 2.3A.3.3 0 1 0 5 2H4a2 2 0 0 0-2 2v5a6 6 0 0 0 6 6v0a6 6 0 0 0 6-6V4a2 2 0 0 0-2-2h-1a.2.2 0 1 0 .3.3"/><path d="M8 15v1a6 6 0 0 0 6 6v0a6 6 0 0 0 6-6v-4"/><circle cx="20" cy="10" r="2"/></svg>';
  if(kind==='consumer') return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>';
  return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/></svg>';
}

function productKey(p){
  return p.productId ? `id:${p.productId}` : `item:${JSON.stringify([p.name,p.spec,p.brand])}`;
}
function setProducts(nextList){
  products = Array.isArray(nextList) ? nextList : [];
  visibleProductsCache = [];
  productByKey = new Map();
  catalogVersion++;
  categoryCountsCache = null;
  sidebarBrandsBaseKey = '';
  sidebarBrandsKey = '';
  sidebarWarehousesKey = '';
  megaPreviewCache.clear();
  for(const p of products){
    if(p && p.visible){
      visibleProductsCache.push(p);
      productByKey.set(productKey(p), p);
    }
  }
  window.dispatchEvent(new CustomEvent('antin-catalog-updated'));
}
function findProduct(key){
  return productByKey.get(key);
}
function money(value){
  return value.toLocaleString('vi-VN')+'đ';
}
function isSignedIn(){
  return Boolean(window.AntinAccount?.profile);
}
function resolvedPriceText(p){
  if(!PRIVATE_PRICES) return String(p.price ?? '').trim() || 'Liên hệ';
  if(!isSignedIn() || priceState!=='ready' || !privatePrices) return null;
  return privatePrices[String(p.productId)] || 'Liên hệ';
}
function priceSummaryFallback(compact=false){
  if(isSignedIn() && priceState==='loading') return 'Đang tải giá…';
  if(isSignedIn() && priceState==='error') return 'Chưa tải được giá';
  return compact ? 'Đăng nhập xem giá' : 'Đăng nhập để xem';
}
function priceSlotMarkup(p,compact=false){
  const resolved=resolvedPriceText(p);
  if(resolved!==null) return `<div class="price">${esc(resolved)}</div>`;
  if(isSignedIn() && priceState==='loading') return '<div class="price price-status">Đang tải giá…</div>';
  if(isSignedIn() && priceState==='error'){
    return `<button type="button" class="price-locked price-retry" data-price-action="retry">${compact?'Lỗi tải giá · Thử lại':'Chưa tải được giá · Thử lại'}</button>`;
  }
  return `<button type="button" class="price-locked" data-price-action="login"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><use href="#ic-lock"/></svg><span>${compact?'Đăng nhập xem giá':'Đăng nhập để xem giá'}</span></button>`;
}
function syncPriceSlots(){
  document.querySelectorAll('[data-price-key]').forEach(slot=>{
    const p=findProduct(slot.dataset.priceKey);
    if(p) slot.innerHTML=priceSlotMarkup(p,slot.dataset.priceCompact==='true');
  });
  renderCart();
  window.dispatchEvent(new CustomEvent('antin-prices-updated'));
}
async function loadPrivatePrices(){
  if(!PRIVATE_PRICES) return;
  const seq=++priceRequestSeq;
  const authHeaders=window.AntinAccount?.headers?.()||{};
  const authToken=authHeaders.Authorization||'';
  const hasSession=Boolean(authToken || window.AntinAccount?.hasToken?.());
  if(!hasSession || !CONFIG.ORDER_API_URL){
    privatePrices=null; privatePricesToken=''; priceState='locked'; syncPriceSlots(); return;
  }
  const sessionMarker=authToken || (window.AntinAccount?.profile?.id ? 'cookie:'+window.AntinAccount.profile.id : 'cookie');
  privatePricesToken=sessionMarker;
  priceState='loading';
  if(isSignedIn()) syncPriceSlots();
  const url=new URL('/prices',CONFIG.ORDER_API_URL).href;
  const creds=window.AntinAccount?.credentials?.()||'omit';
  for(let attempt=0;attempt<2;attempt++){
    const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),12000);
    try{
      const response=await fetch(url,{
        method:'POST',headers:{'Content-Type':'application/json',...(authToken?{Authorization:authToken}:{})},
        body:'{}',credentials:creds,redirect:'error',signal:controller.signal
      });
      const data=await response.json().catch(()=>null);
      if(seq!==priceRequestSeq) return;
      if(response.status===401){
        privatePrices=null; privatePricesToken=''; priceState='locked'; window.AntinAccount?.expire(); syncPriceSlots(); return;
      }
      if(!response.ok || data?.ok!==true || !data.prices || typeof data.prices!=='object'){
        if(attempt===0 && response.status>=500) { await new Promise(r=>setTimeout(r,700)); continue; }
        throw new Error();
      }
      privatePrices=data.prices; priceState='ready';
      if(isSignedIn()) syncPriceSlots();
      return;
    }catch{
      if(seq!==priceRequestSeq) return;
      if(attempt===0){ await new Promise(r=>setTimeout(r,700)); continue; }
      privatePrices=null; privatePricesToken=''; priceState='error';
      if(isSignedIn()) syncPriceSlots();
    }finally{clearTimeout(timeout);}
  }
}
function unitPrice(p){
  const value=resolvedPriceText(p);
  if(value===null) return null;
  if(!/^(?:\d+|\d{1,3}(?:\.\d{3})+)\s*(?:đ|₫|VND)$/i.test(value)) return null;
  const number=Number(value.replace(/\D/g,''));
  return Number.isSafeInteger(number) && number>0 && Number.isSafeInteger(number*MAX_QUANTITY) ? number : null;
}

/* Saved / Wishlist Persistence */
function restoreSaved(){
  try{
    const arr=JSON.parse(localStorage.getItem(SAVED_STORAGE_KEY)||'[]');
    if(!Array.isArray(arr)) return new Set();
    return new Set(arr.filter(k=>typeof k==='string' && findProduct(k)));
  }catch{return new Set();}
}
function saveWishlist(){
  try{localStorage.setItem(SAVED_STORAGE_KEY,JSON.stringify([...savedKeys]));}catch{}
}
function syncSavedUi(){
  const count=savedKeys.size;
  const badge=document.getElementById('savedBadge');
  const toggle=document.getElementById('savedToggle');
  if(badge){badge.textContent=count;badge.hidden=count===0;}
  if(toggle){
    toggle.setAttribute('aria-pressed',String(savedOnly));
    toggle.setAttribute('aria-label',`Sản phẩm đã lưu, ${count} sản phẩm`);
  }
  const check=document.getElementById('filterSavedOnly');
  if(check) check.checked=savedOnly;
  document.querySelectorAll('[data-wishlist-key]').forEach(btn=>{
    const active=savedKeys.has(btn.dataset.wishlistKey);
    btn.setAttribute('aria-pressed',String(active));
    btn.title=active?'Bỏ khỏi danh sách đã lưu':'Lưu sản phẩm';
  });
}
function toggleSaved(key){
  if(!findProduct(key)) return;
  if(savedKeys.has(key)) savedKeys.delete(key);
  else savedKeys.add(key);
  saveWishlist();
  syncSavedUi();
  if(savedOnly) renderProducts();
}

/* Cart Persistence & Totals */
function restoreCart(){
  try{
    const saved=JSON.parse(localStorage.getItem(CART_STORAGE_KEY) || '[]');
    if(!Array.isArray(saved)) return new Map();
    return new Map(saved.filter(item=>item && typeof item.key==='string' && findProduct(item.key)
      && Number.isInteger(item.quantity) && item.quantity>0 && item.quantity<=MAX_QUANTITY)
      .map(item=>[item.key,{quantity:item.quantity,selected:item.selected!==false&&findProduct(item.key).availability!=='out_of_stock'}]));
  }catch{ return new Map(); }
}
function saveCart(){
  cartTouched=true;
  try{
    localStorage.setItem(CART_STORAGE_KEY,JSON.stringify([...cart].map(([key,item])=>({key,...item}))));
  }catch{
    document.getElementById('cartAnnouncement').textContent='Trình duyệt không lưu được giỏ hàng. Lựa chọn vẫn được giữ trong lần mở trang này.';
  }
}
function cartRows(selectedOnly=false){
  return [...cart].flatMap(([key,item])=>{
    const product=findProduct(key);
    return product && (!selectedOnly || (item.selected&&product.availability!=='out_of_stock')) ? [{key,...item,product}] : [];
  });
}
function totals(rows){
  return rows.reduce((result,row)=>{
    const price=unitPrice(row.product);
    result.quantity+=row.quantity;
    if(price===null) result.unknown++;
    else result.amount+=price*row.quantity;
    return result;
  },{quantity:0,amount:0,unknown:0});
}
function totalLabel(rows){
  const summary=totals(rows);
  return summary.unknown===rows.length && rows.length ? 'Liên hệ' : money(summary.amount);
}
function productImage(p,priority=false,compact=false){
  const thumb=safeImageUrl(p.imageThumb);
  const full=safeImageUrl(p.image);
  const retina=safeImageUrl(p.imageRetina);
  const source=thumb||full;
  if(!source) return '<span class="image-placeholder">Ảnh sản phẩm</span>';
  const fallback=full&&source!==full?` data-full-src="${esc(full)}"`:'';
  if(compact){
    return `<img src="${esc(source)}"${fallback} alt="${esc(p.name)}" width="64" height="64" loading="lazy" decoding="async">`;
  }
  const variants=thumb&&retina
    ? ` srcset="${esc(thumb)} 320w, ${esc(retina)} 640w" sizes="(max-width:640px) 44vw, (max-width:1240px) 24vw, 220px"`
    : '';
  const eager=priority==='high'||priority==='eager'||priority===true;
  const fp=priority==='high'?' fetchpriority="high"':'';
  return `<img src="${esc(source)}"${variants}${fallback} alt="${esc(p.name)}" width="320" height="320" loading="${eager?'eager':'lazy'}" decoding="async"${fp}>`;
}

function quantityControl(p,mode='default'){
  const key=productKey(p), quantity=cart.get(key)?.quantity || 0;
  const out=p.availability==='out_of_stock';
  if(mode==='card'){
    return `<div class="quantity-control card-qty-control" data-quantity-key="${esc(key)}" data-has-qty="${quantity>0}">
      <button type="button" class="qty-step" data-cart-action="decrease" data-key="${esc(key)}" aria-label="Giảm số lượng ${esc(p.name)}" ${quantity===0?'disabled':''}>−</button>
      <div class="qty-center">
        ${out
          ? `<button type="button" class="qty-zalo-btn" data-contact="Zalo" data-key="${esc(key)}">Hỏi Zalo</button>`
          : `<button type="button" class="qty-add-btn" data-cart-action="increase" data-key="${esc(key)}" aria-label="Thêm ${esc(p.name)} vào giỏ"><svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><use href="#ic-cart"/></svg><span>Thêm</span></button>
             <input class="qty-input" type="number" min="0" max="${MAX_QUANTITY}" step="1" inputmode="numeric" value="${quantity}" data-cart-action="quantity" data-key="${esc(key)}" aria-label="Số lượng ${esc(p.name)}">`}
      </div>
      <button type="button" class="qty-step qty-plus" data-cart-action="increase" data-key="${esc(key)}" aria-label="Tăng số lượng ${esc(p.name)}" ${quantity===MAX_QUANTITY||out?'disabled':''}>+</button>
    </div>`;
  }
  return `<div class="quantity-control" data-quantity-key="${esc(key)}" data-has-qty="${quantity>0}">
    <button type="button" data-cart-action="decrease" data-key="${esc(key)}" aria-label="Giảm số lượng ${esc(p.name)}" ${quantity===0?'disabled':''}>−</button>
    <input type="number" min="0" max="${MAX_QUANTITY}" step="1" inputmode="numeric" value="${quantity}" data-cart-action="quantity" data-key="${esc(key)}" aria-label="Số lượng ${esc(p.name)}" ${out?'disabled':''}>
    <button type="button" data-cart-action="increase" data-key="${esc(key)}" aria-label="Tăng số lượng ${esc(p.name)}" ${quantity===MAX_QUANTITY||out?'disabled':''}>+</button>
  </div>`;
}
function syncQuantityControls(){
  document.querySelectorAll('[data-quantity-key]').forEach(control=>{
    const key=control.dataset.quantityKey;
    const quantity=cart.get(key)?.quantity || 0;
    const out=findProduct(key)?.availability==='out_of_stock';
    control.dataset.hasQty=String(quantity>0);
    const input=control.querySelector('input');
    if(input) input.value=quantity;
    const dec=control.querySelector('[data-cart-action="decrease"]');
    if(dec) dec.disabled=quantity===0;
    control.querySelectorAll('[data-cart-action="increase"]').forEach(btn=>{
      btn.disabled=quantity===MAX_QUANTITY||out;
    });
    control.closest('.card')?.classList.toggle('in-cart',quantity>0);
  });
}
function setQuantity(key,quantity){
  if(orderSending) return;
  const product=findProduct(key);
  if(!product) return;
  if(product.availability==='out_of_stock'&&quantity>(cart.get(key)?.quantity||0)){
    syncQuantityControls();document.getElementById('cartAnnouncement').textContent='Sản phẩm đã hết hàng. Bạn có thể liên hệ Zalo để hỏi hàng.';return;
  }
  const existed=cart.has(key);
  if(!Number.isInteger(quantity) || quantity<0 || quantity>MAX_QUANTITY){
    syncQuantityControls();
    document.getElementById('cartAnnouncement').textContent=`Nhập số lượng nguyên từ 0 đến ${MAX_QUANTITY}.`;
    return;
  }
  if(quantity===0) cart.delete(key);
  else cart.set(key,{quantity,selected:cart.get(key)?.selected ?? true});
  resetOrderFeedback();
  document.getElementById('cartAnnouncement').textContent=`${product.name}: ${quantity===0?'đã xoá khỏi giỏ hàng':`số lượng ${quantity}`}.`;
  saveCart();
  renderCart(!existed || quantity===0);
}

/* Order Text & Cart Rendering */
function orderText(rows){
  if(!rows.length) return '';
  if(PRIVATE_PRICES && (!isSignedIn() || priceState!=='ready')){
    return isSignedIn() ? 'Đang tải bảng giá để tạo danh sách gửi Zalo…' : 'Đăng nhập tài khoản để xem đơn giá và sao chép danh sách gửi Zalo.';
  }
  const lines=rows.map((row,index)=>{
    const p=row.product, price=unitPrice(p);
    return `${index+1}. ${p.name}${p.productId?` (Mã: ${p.productId})`:''}\n   Số lượng: ${row.quantity} | Đơn giá: ${price===null?'Liên hệ':money(price)} | Thành tiền: ${price===null?'Liên hệ':money(price*row.quantity)}`;
  });
  const summary=totals(rows);
  return `Chào An Tín Pharma, tôi muốn hỏi đặt các sản phẩm sau:\n\n${lines.join('\n\n')}\n\nSố loại: ${rows.length} | Tổng số lượng: ${summary.quantity}\nTạm tính${summary.unknown?' (chỉ sản phẩm có giá)':''}: ${totalLabel(rows)}${summary.unknown?`\nCó ${summary.unknown} sản phẩm cần báo giá.`:''}\nVui lòng xác nhận giá và tình trạng hàng. Cảm ơn!`;
}
function renderCart(refreshItems=true){
  const rows=cartRows(), available=rows.filter(row=>row.product.availability!=='out_of_stock'),selected=available.filter(row=>row.selected), summary=totals(selected), allTotals=totals(rows);
  const pricesHidden=PRIVATE_PRICES && (!isSignedIn() || priceState!=='ready');
  const active=document.activeElement;
  const focus=refreshItems && active?.closest('#cartItems') ? {key:active.dataset.key,action:active.dataset.cartAction} : null;
  document.getElementById('cartBadge').textContent=allTotals.quantity;
  document.getElementById('cartToggle').setAttribute('aria-label',`Giỏ hàng, tổng số lượng ${allTotals.quantity}`);
  document.getElementById('cartBar').hidden=!rows.length;
  document.body.classList.toggle('has-cart',rows.length>0);
  document.getElementById('cartBarCount').textContent=`${rows.length} loại · Số lượng: ${allTotals.quantity}`;
  document.getElementById('cartBarTotal').textContent=pricesHidden?priceSummaryFallback(true):totalLabel(available);
  document.getElementById('cartBarNote').textContent=rows.length>available.length?`${rows.length-available.length} sản phẩm hết hàng, không cộng vào tạm tính`:pricesHidden?(isSignedIn()?priceSummaryFallback():'Đăng nhập để xem giá và tạm tính'):allTotals.unknown?`${allTotals.unknown} sản phẩm cần báo giá`:'Đã thêm vào giỏ hàng';
  document.getElementById('cartSubtitle').textContent=`${rows.length} loại sản phẩm trong giỏ hàng`;
  document.getElementById('cartLineCount').textContent=`(${rows.length})`;
  const selectAll=document.getElementById('selectAll');
  selectAll.checked=available.length>0 && selected.length===available.length;
  selectAll.indeterminate=selected.length>0 && selected.length<available.length;
  selectAll.disabled=!available.length;
  const groups=new Map();
  rows.forEach(row=>{
    const brand=row.product.brand || 'Sản phẩm khác';
    if(!groups.has(brand)) groups.set(brand,[]);
    groups.get(brand).push(row);
  });
  if(refreshItems) document.getElementById('cartItems').innerHTML=rows.length?[...groups].map(([brand,items])=>`
    <section class="cart-group"><h3>${esc(brand)}</h3>${items.map(row=>`
      <article class="cart-item" data-row-key="${esc(row.key)}">
        <input class="item-check" type="checkbox" data-cart-action="select" data-key="${esc(row.key)}" aria-label="Chọn ${esc(row.product.name)}" ${row.selected&&row.product.availability!=='out_of_stock'?'checked':''} ${row.product.availability==='out_of_stock'?'disabled':''}>
        <div class="cart-image">${productImage(row.product,false,true)}</div>
        <div class="cart-item-info"><h4>${esc(row.product.name)}</h4>
          <div class="cart-item-price" data-price-key="${esc(row.key)}" data-price-compact="true">${priceSlotMarkup(row.product,true)}</div>
          ${row.product.availability==='out_of_stock'?'<span class="stock-badge">Hết hàng</span>':''}
          <div class="cart-item-bottom">${quantityControl(row.product)}<button class="remove-item" type="button" data-cart-action="remove" data-key="${esc(row.key)}" aria-label="Xoá ${esc(row.product.name)} khỏi giỏ hàng">Xoá</button></div>
          <small class="line-total">Thành tiền: <b>${pricesHidden?esc(priceSummaryFallback()):unitPrice(row.product)===null?'Liên hệ':money(unitPrice(row.product)*row.quantity)}</b></small>
        </div>
      </article>`).join('')}</section>`).join('')
    : '<div class="cart-empty"><span aria-hidden="true">＋</span><h3>Giỏ hàng đang trống</h3><p>Bấm nút “Thêm” trên sản phẩm để thêm vào giỏ hàng.</p></div>';
  document.getElementById('selectedLines').textContent=selected.length;
  document.getElementById('selectedQuantity').textContent=summary.quantity;
  document.getElementById('selectedTotal').textContent=pricesHidden?priceSummaryFallback():totalLabel(selected);
  document.getElementById('cartPriceNote').textContent=pricesHidden
    ? (isSignedIn() ? (priceState==='error' ? 'Chưa tải được bảng giá. Bấm “Thử lại” hoặc tải lại trang.' : 'Đang tải bảng giá từ máy chủ An Tín Pharma.') : 'Đăng nhập tài khoản để xem đơn giá và tạm tính.')
    : summary.unknown
    ? `Có ${summary.unknown} sản phẩm cần báo giá. Tạm tính chỉ cộng các sản phẩm có giá; liên hệ để xác nhận tổng tiền.`
    : 'Giá được xác nhận khi liên hệ.';
  ['deleteCart','checkoutCart','copyOrder'].forEach(id=>document.getElementById(id).disabled=!selected.length);
  document.getElementById('orderMessage').value=orderText(selected);
  document.getElementById('cartFeedback').textContent='';
  syncQuantityControls();
  document.querySelectorAll('[data-row-key]').forEach(element=>{
    const row=rows.find(item=>item.key===element.dataset.rowKey);
    if(!row) return;
    element.querySelector('.item-check').checked=row.selected&&row.product.availability!=='out_of_stock';
    const price=unitPrice(row.product);
    element.querySelector('.line-total b').textContent=pricesHidden?priceSummaryFallback():price===null?'Liên hệ':money(price*row.quantity);
  });
  if(focus){
    const replacement=[...document.querySelectorAll('#cartItems [data-cart-action]')].find(el=>el.dataset.key===focus.key && el.dataset.cartAction===focus.action);
    (replacement && !replacement.disabled ? replacement : document.getElementById('continueShopping')).focus({preventScroll:true});
  }
  refreshOrderForm();
}

/* Categories, Mega Menu, Sidebar Brands, Groups & Departments */
function visibleProducts(){
  return visibleProductsCache;
}
function categoryCounts(){
  if(categoryCountsCache) return categoryCountsCache;
  const counts=new Map();
  let total=0;
  for(const p of visibleProducts()){
    total++;
    if(p.category) counts.set(p.category,(counts.get(p.category)||0)+1);
  }
  counts.set('Tất cả',total);
  categoryCountsCache=counts;
  return counts;
}
function rebuildCategories(){
  const counts=categoryCounts();
  const list=[...counts.keys()].filter(c=>c!=='Tất cả').sort((a,b)=>(counts.get(b)||0)-(counts.get(a)||0));
  categories=['Tất cả',...list];
  if(!categories.includes(activeCategory)) activeCategory='Tất cả';
  if(!categories.includes(megaActiveCategory)) megaActiveCategory='Tất cả';
}
function selectCategory(cat,{scroll=true}={}){
  activeCategory=categories.includes(cat)?cat:'Tất cả';
  closeFilterMenu();
  closeMobileNav();
  renderCategories();
  renderProducts();
  if(scroll) revealSearchResults();
}
function renderCategories(){
  const counts=categoryCounts();
  document.getElementById('categories').innerHTML=categories.map(c=>`
    <button type="button" class="chip ${c===activeCategory?'active':''}" aria-pressed="${c===activeCategory}" data-cat="${esc(c)}">
      <span>${esc(c)}</span><span class="chip-count">${counts.get(c)||0}</span>
    </button>`).join('');
  document.getElementById('sidebarCategories').innerHTML=categories.map(c=>`
    <button type="button" class="sidebar-radio-btn ${c===activeCategory?'active':''}" role="radio" aria-checked="${c===activeCategory}" data-cat="${esc(c)}">
      <span class="radio-dot" aria-hidden="true"></span>
      <span class="radio-label">${esc(c==='Tất cả'?'Tất cả danh mục':c)}</span>
      <span class="radio-count">${counts.get(c)||0}</span>
    </button>`).join('');
  document.getElementById('mobileNavCategories').innerHTML=categories.filter(c=>c!=='Tất cả').map(c=>`
    <button type="button" class="mega-cat-btn ${c===activeCategory?'is-active':''}" data-cat="${esc(c)}" data-close-mobile-nav>
      <span class="mega-cat-icon">${categoryIconSvg(c)}</span>
      <span>${esc(c)}</span>
      <span class="mega-cat-count">${counts.get(c)||0}</span>
    </button>`).join('');
  if(openFilterToggle?.id==='categoryMegaToggle') renderMegaMenu();
}
function renderMegaMenu(){
  const counts=categoryCounts();
  const listEl=document.getElementById('megaCategoryList');
  if(!listEl) return;
  listEl.innerHTML=categories.map(c=>`
    <button type="button" class="mega-cat-btn ${c===megaActiveCategory?'is-active':''}" data-mega-cat="${esc(c)}">
      <span class="mega-cat-icon">${categoryIconSvg(c)}</span>
      <span>${esc(c==='Tất cả'?'Tất cả sản phẩm':c)}</span>
      <span class="mega-cat-count">${counts.get(c)||0}</span>
    </button>`).join('');
  renderMegaPreview(megaActiveCategory);
}
function renderMegaPreview(cat){
  const preview=document.getElementById('megaCategoryPreview');
  if(!preview) return;
  let html=megaPreviewCache.get(cat);
  if(html===undefined){
    const subset=visibleProducts().filter(p=>cat==='Tất cả'||p.category===cat);
    const groupCountMap=new Map();
    const brandCountMap=new Map();
    for(const p of subset){
      const g=GROUPS.groupFor(p);
      if(g && g.id!=='unassigned') groupCountMap.set(g.id,{label:g.label,count:(groupCountMap.get(g.id)?.count||0)+1});
      if(p.brand) brandCountMap.set(p.brand,(brandCountMap.get(p.brand)||0)+1);
    }
    const topGroups=[...groupCountMap.entries()].sort((a,b)=>b[1].count-a[1].count).slice(0,12);
    const topBrands=[...brandCountMap.entries()].sort((a,b)=>b[1]-a[1]).slice(0,10);
    const title=cat==='Tất cả'?'Khám phá toàn bộ danh mục An Tín Pharma':cat;
    html=`
      <div class="mega-preview-head">
        <div><h3>${esc(title)}</h3><small style="color:var(--ink-500)">${subset.length} sản phẩm đang hiển thị</small></div>
        <button type="button" data-cat="${esc(cat)}">Xem tất cả →</button>
      </div>
      ${topGroups.length?`<div class="mega-preview-section"><h4>Nhóm công dụng nổi bật</h4><div class="mega-tag-grid">${topGroups.map(([id,info])=>`<button type="button" class="mega-tag" data-mega-pick-group="${esc(id)}" data-mega-parent-cat="${esc(cat)}">${esc(info.label)} (${info.count})</button>`).join('')}</div></div>`:''}
      ${topBrands.length?`<div class="mega-preview-section"><h4>Hãng sản xuất tiêu biểu</h4><div class="mega-tag-grid">${topBrands.map(([brand,count])=>`<button type="button" class="mega-tag" data-mega-pick-brand="${esc(brand)}" data-mega-parent-cat="${esc(cat)}">${esc(brand)} (${count})</button>`).join('')}</div></div>`:''}
    `;
    megaPreviewCache.set(cat,html);
  }
  preview.innerHTML=html;
}

function renderSidebarBrands(){
  const container=document.getElementById('sidebarBrands');
  const moreBtn=document.getElementById('toggleMoreBrands');
  if(!container) return;
  const baseKey=`${catalogVersion}|${activeCategory}`;
  if(sidebarBrandsBaseKey!==baseKey){
    const counts=new Map();
    let total=0;
    for(const p of visibleProducts()){
      if(activeCategory!=='Tất cả' && p.category!==activeCategory) continue;
      total++;
      if(p.brand) counts.set(p.brand,(counts.get(p.brand)||0)+1);
    }
    sidebarBrandsBaseList=[...counts.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0],'vi'));
    sidebarBrandsBaseCount=total;
    sidebarBrandsBaseKey=baseKey;
  }
  const needle=stripAccents(brandSearchQuery.trim()).toLowerCase();
  const renderKey=`${baseKey}|${needle}|${showAllBrands}`;
  const selectedInVisible=activeBrand==='all' || Boolean(container.querySelector(`[data-brand="${CSS.escape(activeBrand)}"]`));
  if(sidebarBrandsKey===renderKey && selectedInVisible){
    container.querySelectorAll('[data-brand]').forEach(btn=>{
      const on=btn.dataset.brand===activeBrand;
      btn.classList.toggle('active',on);
      btn.setAttribute('aria-checked',String(on));
    });
    return;
  }
  let list=sidebarBrandsBaseList;
  if(needle) list=list.filter(([brand])=>stripAccents(brand).toLowerCase().includes(needle));
  const limit=(showAllBrands||needle)?list.length:8;
  const visibleList=list.slice(0,limit);
  if(activeBrand!=='all' && !visibleList.some(([b])=>b===activeBrand)){
    const found=sidebarBrandsBaseList.find(([b])=>b===activeBrand);
    if(found) visibleList.unshift(found);
  }
  const allBtn=`<button type="button" class="sidebar-radio-btn ${activeBrand==='all'?'active':''}" role="radio" aria-checked="${activeBrand==='all'}" data-brand="all"><span class="radio-dot" aria-hidden="true"></span><span class="radio-label">Tất cả thương hiệu</span><span class="radio-count">${sidebarBrandsBaseCount}</span></button>`;
  container.innerHTML=allBtn+visibleList.map(([brand,count])=>`
    <button type="button" class="sidebar-radio-btn ${activeBrand===brand?'active':''}" role="radio" aria-checked="${activeBrand===brand}" data-brand="${esc(brand)}">
      <span class="radio-dot" aria-hidden="true"></span>
      <span class="radio-label" title="${esc(brand)}">${esc(brand)}</span>
      <span class="radio-count">${count}</span>
    </button>`).join('');
  sidebarBrandsKey=renderKey;
  const remaining=list.length-limit;
  if(moreBtn){
    if(!needle && list.length>8){
      moreBtn.hidden=false;
      moreBtn.textContent=showAllBrands?'Thu gọn danh sách thương hiệu':`Xem thêm ${remaining} thương hiệu`;
    }else{
      moreBtn.hidden=true;
    }
  }
}

function isFacetUiOpen(){
  return openFilterToggle?.id==='groupToggle'
    || openFilterToggle?.id==='departmentToggle'
    || Boolean(document.getElementById('groupPanel')?.open)
    || Boolean(document.getElementById('departmentPanel')?.open);
}
function ensureGroupsRendered(){
  if(groupsRenderedVersion===catalogVersion) return;
  const activeGroupIds=new Set();
  for(const p of visibleProducts()){
    const g=GROUPS.groupFor(p);
    if(g?.id) activeGroupIds.add(g.id);
  }
  const button=(id,label)=>`<button type="button" class="group-button" data-group="${esc(id)}" aria-pressed="false"><span>${esc(label)}</span><span class="group-count" data-group-count="${esc(id)}">0</span></button>`;
  const markup=button('all','Tất cả sản phẩm')+GROUPS.sections.map(section=>{
    const children=section.children.filter(group=>activeGroupIds.has(group.id));
    if(!children.length)return '';
    return `<details class="group-section" data-section="${section.id}" ${section.id==='medicines'?'open':''}><summary><span>${esc(section.label)}</span><span class="group-count" data-group-count="${section.id}"></span></summary><div>${button(section.id,'Tất cả '+section.label.toLocaleLowerCase('vi'))}${children.map(group=>button(group.id,group.label)).join('')}</div></details>`;
  }).join('')+button('unassigned','Chưa phân nhóm');
  document.querySelectorAll('[data-group-options]').forEach(element=>element.innerHTML=markup);
  groupsRenderedVersion=catalogVersion;
}
function ensureDepartmentsRendered(){
  if(departmentsRenderedVersion===catalogVersion) return;
  const options=[{id:'all',label:'Tất cả khoa'},...DEPARTMENTS.definitions];
  const markup=options.map(department=>`<button type="button" class="group-button" data-department="${esc(department.id)}" aria-pressed="false"><span>${esc(department.label)}</span><span class="group-count" data-department-count="${esc(department.id)}">0</span></button>`).join('');
  document.querySelectorAll('[data-department-options]').forEach(element=>element.innerHTML=markup);
  departmentsRenderedVersion=catalogVersion;
}
function renderGroups(){
  groupsRenderedVersion=-1;
  if(isFacetUiOpen()) ensureGroupsRendered();
}
function renderDepartments(){
  departmentsRenderedVersion=-1;
  if(isFacetUiOpen()) ensureDepartmentsRendered();
}
function countActiveFilters(){
  let n=0;
  if(activeCategory!=='Tất cả') n++;
  if(activeGroup!=='all') n++;
  if(activeDepartment!=='all') n++;
  if(activeBrand!=='all') n++;
  if(activeWarehouse!=='all') n++;
  if(inStockOnly) n++;
  if(savedOnly) n++;
  return n;
}
function warehouseMatches(p,wh){
  if(wh==='all') return true;
  if(p.availability==='out_of_stock') return false;
  const split=p.warehouses && typeof p.warehouses==='object';
  if(!split) return wh==='dn';
  if(wh==='dn') return p.warehouses.dn==='in_stock';
  if(wh==='bd') return p.warehouses.bd==='in_stock';
  if(wh==='both') return p.warehouses.dn==='in_stock' && p.warehouses.bd==='in_stock';
  return true;
}
function warehouseStatusMarkup(p,detailed=false){
  const out=p.availability==='out_of_stock';
  const split=p.warehouses && typeof p.warehouses==='object';
  if(split){
    const dnOk=!out && p.warehouses.dn==='in_stock';
    const bdOk=!out && p.warehouses.bd==='in_stock';
    if(detailed){
      return `<div class="wh-status-grid">
        <span class="wh-chip ${dnOk?'is-in':'is-out'}"><span class="wh-dot" aria-hidden="true"></span>Kho Đà Nẵng: <strong>${dnOk?'Còn hàng':'Hết hàng'}</strong></span>
        <span class="wh-chip ${bdOk?'is-in':'is-out'}"><span class="wh-dot" aria-hidden="true"></span>Kho BD: <strong>${bdOk?'Còn hàng':'Hết hàng'}</strong></span>
      </div>`;
    }
    return `<div class="wh-row" aria-label="Tình trạng 2 kho">
      <span class="wh-pill ${dnOk?'is-in':'is-out'}" title="Kho Đà Nẵng: ${dnOk?'Còn hàng':'Hết hàng'}"><span class="wh-dot" aria-hidden="true"></span>Kho ĐN</span>
      <span class="wh-pill ${bdOk?'is-in':'is-out'}" title="Kho BD (Miền Nam): ${bdOk?'Còn hàng':'Hết hàng'}"><span class="wh-dot" aria-hidden="true"></span>Kho BD</span>
    </div>`;
  }
  if(detailed){
    return `<div class="wh-status-grid"><span class="wh-chip ${out?'is-out':'is-in'}"><span class="wh-dot" aria-hidden="true"></span>${out?'Tạm hết hàng — Liên hệ Zalo để hỏi hàng':'Còn hàng sẵn sàng đặt'}</span></div>`;
  }
  return `<div class="stock-line ${out?'is-out':''}"><span class="stock-dot" aria-hidden="true"></span><span>${out?'Hết hàng':'Còn hàng'}</span></div>`;
}
function renderSidebarWarehouses(){
  const container=document.getElementById('sidebarWarehouses');
  if(!container) return;
  const key=`${catalogVersion}|${activeCategory}`;
  if(sidebarWarehousesKey===key){
    container.querySelectorAll('[data-warehouse]').forEach(btn=>{
      const on=btn.dataset.warehouse===activeWarehouse;
      btn.classList.toggle('active',on);
      btn.setAttribute('aria-checked',String(on));
    });
    return;
  }
  let total=0,dn=0,bd=0,both=0;
  for(const p of visibleProducts()){
    if(activeCategory!=='Tất cả' && p.category!==activeCategory) continue;
    total++;
    const hasDn=warehouseMatches(p,'dn');
    const hasBd=warehouseMatches(p,'bd');
    if(hasDn) dn++;
    if(hasBd) bd++;
    if(hasDn && hasBd) both++;
  }
  const options=[
    ['all','Tất cả kho',total],
    ['dn','Kho Đà Nẵng (Còn hàng)',dn],
    ['bd','Kho BD — Miền Nam',bd],
    ['both','Sẵn hàng cả 2 kho',both],
  ];
  container.innerHTML=options.map(([id,label,count])=>`
    <button type="button" class="sidebar-radio-btn ${activeWarehouse===id?'active':''}" role="radio" aria-checked="${activeWarehouse===id}" data-warehouse="${id}">
      <span class="radio-dot" aria-hidden="true"></span>
      <span class="radio-label">${esc(label)}</span>
      <span class="radio-count">${count}</span>
    </button>`).join('');
  sidebarWarehousesKey=key;
}
function brandMonogram(name=''){
  const parts=String(name).trim().split(/[\s-]+/).filter(Boolean);
  if(parts.length>=2) return (parts[0][0]+parts[1][0]).toUpperCase();
  return String(name).trim().slice(0,2).toUpperCase() || 'AT';
}
function defaultBrandBanners(){
  const counts=new Map();
  for(const p of visibleProducts()){
    if(p.brand) counts.set(p.brand,(counts.get(p.brand)||0)+1);
  }
  const hasBrand=name=>counts.get(name)||0;
  const slides=[];
  if(hasBrand('Domesco')){
    slides.push({
      id:'def-domesco',badge:'ĐỐI TÁC DƯỢC PHẨM NỔI BẬT',brand:'Domesco',
      title:'Domesco — Danh mục dược phẩm chính hãng tại An Tín Pharma',
      subtitle:`${hasBrand('Domesco')} sản phẩm thuốc kê đơn, không kê đơn & hỗ trợ sức khỏe sẵn sàng tra cứu tại Kho Đà Nẵng và Kho BD.`,
      ctaText:'Xem danh mục Domesco →',linkType:'brand',linkValue:'Domesco',theme:'teal',image:''
    });
  }
  if(hasBrand('DHG Pharma')){
    slides.push({
      id:'def-dhg',badge:'HÃNG DƯỢC TIÊU BIỂU',brand:'DHG Pharma',
      title:'Dược Hậu Giang (DHG Pharma) — Nguồn hàng ổn định cho nhà thuốc',
      subtitle:`${hasBrand('DHG Pharma')} sản phẩm chính hãng, minh bạch hoạt chất & phân loại kê đơn, cập nhật bảng giá định kỳ hằng ngày.`,
      ctaText:'Xem sản phẩm DHG Pharma →',linkType:'brand',linkValue:'DHG Pharma',theme:'navy',image:''
    });
  }
  if(hasBrand('Traphaco')){
    slides.push({
      id:'def-traphaco',badge:'THƯƠNG HIỆU DƯỢC PHẨM',brand:'Traphaco',
      title:'Traphaco — Đông dược hiện đại & thuốc thiết yếu cho quầy thuốc',
      subtitle:`${hasBrand('Traphaco')} sản phẩm được nhà thuốc tin dùng, đăng nhập tài khoản để xem giá sỉ và gửi yêu cầu đặt hàng nhanh.`,
      ctaText:'Xem sản phẩm Traphaco →',linkType:'brand',linkValue:'Traphaco',theme:'emerald',image:''
    });
  }
  if(hasBrand('Mega We Care')){
    slides.push({
      id:'def-mega',badge:'CHĂM SÓC SỨC KHỎE',brand:'Mega We Care',
      title:'Mega We Care — Vitamin, khoáng chất & thực phẩm bảo vệ sức khỏe',
      subtitle:`${hasBrand('Mega We Care')} sản phẩm chính hãng, hỗ trợ tra cứu hoạt chất và xác nhận đơn nhanh qua Zalo OA.`,
      ctaText:'Xem sản phẩm Mega We Care →',linkType:'brand',linkValue:'Mega We Care',theme:'amber',image:''
    });
  }
  slides.push({
    id:'def-advertise',badge:'QUẢNG CÁO HÃNG DƯỢC',brand:'An Tín Pharma',
    title:'Đặt banner quảng cáo hãng dược & chiến dịch ra mắt sản phẩm mới',
    subtitle:'Hiển thị nổi bật ngay đầu trang antinpharma.vn, tiếp cận trực tiếp nhà thuốc, quầy thuốc và phòng khám đặt hàng hằng ngày.',
    ctaText:'Liên hệ đặt quảng cáo qua Zalo OA →',linkType:'zalo',linkValue:'',theme:'rose',image:''
  });
  return slides;
}
function normalizeBannerSec(val){
  const n=Number(val);
  if(n===0) return 0;
  if(Number.isFinite(n) && n>=2 && n<=30) return Math.round(n);
  return 5;
}
function getActiveBanners(){
  return customBanners.length ? customBanners : defaultBrandBanners();
}
function updateAdCounter(){
  const counter=document.getElementById('adCounter');
  if(!counter) return;
  const slides=getActiveBanners();
  if(slides.length<=1){counter.hidden=true;return;}
  counter.hidden=false;
  counter.textContent=bannerIntervalSec>0
    ? `${activeAdIndex+1} / ${slides.length} · ${bannerIntervalSec}s`
    : `${activeAdIndex+1} / ${slides.length}`;
}
function restartAdProgress(){
  const bar=document.getElementById('adProgress');
  const fill=document.getElementById('adProgressFill');
  if(!bar || !fill) return;
  const slides=getActiveBanners();
  if(slides.length<=1 || bannerIntervalSec<=0){
    bar.hidden=true;
    bar.classList.remove('is-running','is-paused');
    return;
  }
  bar.hidden=false;
  bar.style.setProperty('--ad-duration',`${bannerIntervalSec*1000}ms`);
  bar.classList.remove('is-running','is-paused');
  void fill.offsetWidth;
  bar.classList.add('is-running');
  if(adPausedByHover || document.hidden) bar.classList.add('is-paused');
}
function setAdSlide(index,{restartProgress=false}={}){
  const slides=getActiveBanners();
  if(!slides.length) return;
  activeAdIndex=((index%slides.length)+slides.length)%slides.length;
  const track=document.getElementById('adSlides');
  if(track) track.style.transform=`translateX(-${activeAdIndex*100}%)`;
  document.querySelectorAll('#adDots .ad-dot').forEach((dot,idx)=>{
    dot.setAttribute('aria-selected',String(idx===activeAdIndex));
  });
  updateAdCounter();
  if(restartProgress) restartAdProgress();
}
function stopAdAutoplay(){
  if(adAutoTimer){clearInterval(adAutoTimer);adAutoTimer=null;}
  const bar=document.getElementById('adProgress');
  if(bar) bar.classList.add('is-paused');
}
function startAdAutoplay(){
  if(adAutoTimer){clearInterval(adAutoTimer);adAutoTimer=null;}
  const slides=getActiveBanners();
  const bar=document.getElementById('adProgress');
  if(slides.length<=1 || bannerIntervalSec<=0){
    if(bar){bar.hidden=true;bar.classList.remove('is-running','is-paused');}
    return;
  }
  if(document.hidden || adPausedByHover){
    if(bar) bar.classList.add('is-paused');
    return;
  }
  restartAdProgress();
  adAutoTimer=setInterval(()=>setAdSlide(activeAdIndex+1,{restartProgress:true}),bannerIntervalSec*1000);
}
function normalizeLookupKey(text){
  return stripAccents(String(text||'')).toLowerCase().replace(/\s*&\s*/g,' & ').replace(/\s+/g,' ').trim();
}
function compactLookupKey(text){
  return stripAccents(String(text||'')).toLowerCase().replace(/[^a-z0-9]+/g,'');
}
function resolveBrandName(raw){
  const norm=normalizeLookupKey(raw);
  if(!norm) return '';
  const brands=[...new Set(visibleProducts().map(p=>p.brand).filter(Boolean))];
  const exact=brands.find(b=>normalizeLookupKey(b)===norm);
  if(exact) return exact;
  const compact=compactLookupKey(raw);
  if(compact){
    const byCompact=brands.find(b=>compactLookupKey(b)===compact);
    if(byCompact) return byCompact;
  }
  return '';
}
function resolveCategoryName(raw){
  const norm=normalizeLookupKey(raw);
  if(!norm) return '';
  return categories.find(c=>c!=='Tất cả' && normalizeLookupKey(c)===norm) || '';
}
function applyBannerAction(type,val,fallbackBrand=''){
  const targetVal=String(val||'').trim();
  const brandHint=String(fallbackBrand||'').trim();
  if(type==='url'){
    try{
      const parsed=new URL(targetVal);
      if(parsed.protocol==='https:' && !parsed.username && !parsed.password){
        window.open(parsed.href,'_blank','noopener,noreferrer');
        return;
      }
    }catch{}
  }
  if(type==='zalo'){
    if(CONFIG.ZALO_URL) window.open(CONFIG.ZALO_URL,'_blank','noopener,noreferrer');
    return;
  }
  const resetCompetingFilters=(keepSearch=false)=>{
    activeGroup='all';
    activeDepartment='all';
    activeWarehouse='all';
    inStockOnly=false;
    savedOnly=false;
    if(!keepSearch){
      document.getElementById('searchInput').value='';
      document.getElementById('searchClear').hidden=true;
      hideSearchSuggest();
    }
    closeFilterMenu();
    closeMobileNav();
  };
  const applyBrand=(matchedBrand)=>{
    resetCompetingFilters(false);
    activeCategory='Tất cả';
    activeBrand=matchedBrand;
    renderCategories();
    renderProducts();
    revealSearchResults();
  };
  const applyCategory=(matchedCat)=>{
    resetCompetingFilters(false);
    activeBrand='all';
    selectCategory(matchedCat);
  };
  const applySearch=(query)=>{
    resetCompetingFilters(true);
    activeCategory='Tất cả';
    activeBrand='all';
    const input=document.getElementById('searchInput');
    input.value=query;
    document.getElementById('searchClear').hidden=!query;
    hideSearchSuggest();
    renderCategories();
    renderProducts();
    revealSearchResults();
  };
  if(type==='category'){
    const matchedCat=resolveCategoryName(targetVal);
    if(matchedCat){applyCategory(matchedCat);return;}
    const matchedBrand=resolveBrandName(targetVal)||resolveBrandName(brandHint);
    if(matchedBrand){applyBrand(matchedBrand);return;}
    if(targetVal||brandHint){applySearch(targetVal||brandHint);return;}
  }
  if(type==='brand'){
    const matchedBrand=resolveBrandName(targetVal)||resolveBrandName(brandHint);
    if(matchedBrand){applyBrand(matchedBrand);return;}
    const matchedCat=resolveCategoryName(targetVal);
    if(matchedCat){applyCategory(matchedCat);return;}
    if(targetVal||brandHint){applySearch(targetVal||brandHint);return;}
  }
  if(CONFIG.ZALO_URL) window.open(CONFIG.ZALO_URL,'_blank','noopener,noreferrer');
}
function renderBrandAds(){
  const slidesEl=document.getElementById('adSlides');
  const dotsEl=document.getElementById('adDots');
  const prevBtn=document.getElementById('adPrev');
  const nextBtn=document.getElementById('adNext');
  if(!slidesEl || !dotsEl) return;
  const slides=getActiveBanners();
  const brandCounts=new Map();
  for(const p of visibleProducts()){
    if(p.brand) brandCounts.set(p.brand,(brandCounts.get(p.brand)||0)+1);
  }
  slidesEl.innerHTML=slides.map((b,idx)=>{
    const theme=['teal','navy','emerald','amber','rose'].includes(b.theme)?b.theme:'teal';
    const bannerImg=safeImageUrl(b.image);
    const hasImg=Boolean(bannerImg);
    const hasCopy=Boolean(b.title||b.subtitle||b.badge);
    const count=b.brand && brandCounts.has(b.brand) ? `${brandCounts.get(b.brand)} sản phẩm` : 'Chính hãng tại An Tín';
    const actionAttrs=`data-ad-type="${esc(b.linkType||'brand')}" data-ad-val="${esc(b.linkValue||b.brand||'')}" data-ad-brand="${esc(b.brand||'')}"`;
    if(hasImg){
      return `<article class="ad-slide has-image ${hasCopy?'':'image-only'} theme-${theme}" ${actionAttrs} aria-label="Banner ${idx+1}">
        <img class="ad-slide-bg" src="${esc(bannerImg)}" alt="${esc(b.title||b.brand||'Quảng cáo hãng dược')}" loading="${idx===0?'eager':'lazy'}" decoding="async" fetchpriority="${idx===0?'high':'low'}">
        <div class="ad-slide-content">
          ${b.badge?`<span class="ad-slide-kicker">${esc(b.badge)}</span>`:''}
          ${b.title?`<h2 class="ad-slide-title">${esc(b.title)}</h2>`:''}
          ${b.subtitle?`<p class="ad-slide-sub">${esc(b.subtitle)}</p>`:''}
          <button type="button" class="ad-slide-cta" ${actionAttrs}>${esc(b.ctaText||'Xem ngay')}</button>
        </div>
      </article>`;
    }
    return `<article class="ad-slide theme-${theme}" ${actionAttrs} aria-label="Banner ${idx+1}">
      <div class="ad-slide-content">
        ${b.badge?`<span class="ad-slide-kicker">${esc(b.badge)}</span>`:''}
        <h2 class="ad-slide-title">${esc(b.title||b.brand)}</h2>
        ${b.subtitle?`<p class="ad-slide-sub">${esc(b.subtitle)}</p>`:''}
        <button type="button" class="ad-slide-cta" ${actionAttrs}>${esc(b.ctaText||'Xem sản phẩm')}</button>
      </div>
      <div class="ad-slide-badge-card" aria-hidden="true">
        <span class="ad-brand-mono">${esc(brandMonogram(b.brand||b.title))}</span>
        <strong>${esc(b.brand||'An Tín Pharma')}</strong>
        <span>${esc(count)}</span>
      </div>
    </article>`;
  }).join('');
  dotsEl.innerHTML=slides.length>1?slides.map((b,idx)=>`<button type="button" class="ad-dot" role="tab" aria-selected="${idx===0}" aria-label="Banner ${idx+1}: ${esc(b.brand||b.title||'')}" data-ad-dot="${idx}"></button>`).join(''):'';
  if(prevBtn) prevBtn.hidden=slides.length<=1;
  if(nextBtn) nextBtn.hidden=slides.length<=1;
  activeAdIndex=0;
  setAdSlide(0);
  startAdAutoplay();
}
function renderFeaturedBrandsRail(){
  const rail=document.getElementById('featuredBrandsRail');
  if(!rail) return;
  if(featuredBrandsRenderedVersion===catalogVersion){
    rail.querySelectorAll('.brand-rail-pill').forEach(btn=>{
      btn.classList.toggle('active',btn.dataset.brand===activeBrand);
    });
    return;
  }
  const counts=new Map();
  for(const p of visibleProducts()){
    if(p.brand) counts.set(p.brand,(counts.get(p.brand)||0)+1);
  }
  const top=[...counts.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0],'vi')).slice(0,12);
  rail.innerHTML=top.map(([brand,count])=>`
    <button type="button" class="brand-rail-pill ${activeBrand===brand?'active':''}" data-brand="${esc(brand)}" title="Xem ${count} sản phẩm của ${esc(brand)}">
      <span class="brand-rail-mono" aria-hidden="true">${esc(brandMonogram(brand))}</span>
      <span>${esc(brand)}</span>
      <span class="brand-rail-cnt">${count}</span>
    </button>`).join('');
  featuredBrandsRenderedVersion=catalogVersion;
}
function updatePageHeading(resultCount){
  const heading=document.getElementById('catalogHeading');
  const subtitle=document.getElementById('catalogSubtitle');
  const crumbSep=document.getElementById('crumbSep');
  const crumbCurrent=document.getElementById('crumbCurrent');
  if(savedOnly){
    heading.textContent='Sản phẩm đã lưu';
    subtitle.textContent='Danh sách sản phẩm bạn đã đánh dấu để tra cứu và đặt hàng nhanh.';
    crumbSep.hidden=false;crumbCurrent.hidden=false;crumbCurrent.textContent='Sản phẩm đã lưu';
  }else if(activeCategory!=='Tất cả'){
    heading.textContent=activeCategory;
    subtitle.textContent=`Danh mục ${activeCategory} tại An Tín Pharma — tra cứu hoạt chất, quy cách và đăng nhập xem giá.`;
    crumbSep.hidden=false;crumbCurrent.hidden=false;crumbCurrent.textContent=activeCategory;
  }else if(activeBrand!=='all'){
    heading.textContent=activeBrand;
    subtitle.textContent=`Các sản phẩm từ nhà sản xuất ${activeBrand} đang phân phối tại An Tín Pharma.`;
    crumbSep.hidden=false;crumbCurrent.hidden=false;crumbCurrent.textContent=activeBrand;
  }else{
    heading.textContent='Tất cả sản phẩm';
    subtitle.textContent='Tìm kiếm nhanh. Lọc dễ dàng. Đăng nhập tài khoản để xem giá bán và gửi yêu cầu đặt hàng.';
    crumbSep.hidden=true;crumbCurrent.hidden=true;crumbCurrent.textContent='';
  }
  document.getElementById('count').textContent=`${resultCount.toLocaleString('vi-VN')} sản phẩm`;
  const summary=document.getElementById('toolbarSummary');
  if(summary) summary.innerHTML=`<strong>${resultCount.toLocaleString('vi-VN')}</strong> sản phẩm đang hiển thị`;
}
function syncFacetCounts(force=false){
  if(!force && (!facetsDirty || !isFacetUiOpen())) return;
  ensureGroupsRendered();
  ensureDepartmentsRendered();
  const {groupCounts,departmentCounts}=DEPARTMENTS.facetCounts(lastCandidates,activeGroup,activeDepartment);
  document.querySelectorAll('[data-group-count]').forEach(el=>el.textContent=groupCounts[el.dataset.groupCount]||0);
  document.querySelectorAll('[data-group]').forEach(button=>{
    const selected=button.dataset.group===activeGroup;
    button.classList.toggle('active',selected);
    button.setAttribute('aria-pressed',String(selected));
  });
  document.querySelectorAll('[data-section]').forEach(el=>{
    const section=GROUPS.sections.find(s=>s.id===el.dataset.section);
    el.classList.toggle('has-selection',activeGroup===section.id||section.children.some(g=>g.id===activeGroup));
  });
  document.querySelectorAll('[data-department-count]').forEach(el=>el.textContent=departmentCounts[el.dataset.departmentCount]||0);
  document.querySelectorAll('[data-department]').forEach(button=>{
    const selected=button.dataset.department===activeDepartment;
    button.classList.toggle('active',selected);
    button.setAttribute('aria-pressed',String(selected));
  });
  facetsDirty=false;
}
function refreshGroupFilters(candidates,resultCount){
  lastCandidates=candidates;
  facetsDirty=true;
  if(isFacetUiOpen()) syncFacetCounts(true);
  const query=document.getElementById('searchInput').value.trim();
  const whLabels={dn:'Kho Đà Nẵng',bd:'Kho BD (Miền Nam)',both:'Có hàng cả 2 kho'};
  const labels=[
    query?`Từ khóa “${query}” (${resultCount})`:'',
    activeCategory!=='Tất cả'?activeCategory:'',
    activeWarehouse!=='all'?whLabels[activeWarehouse]:'',
    activeBrand!=='all'?`Hãng: ${activeBrand}`:'',
    activeDepartment!=='all'?`Khoa: ${DEPARTMENTS.labelFor(activeDepartment)}`:'',
    activeGroup!=='all'?GROUPS.labelFor(activeGroup):'',
    inStockOnly?'Chỉ còn hàng':'',
    savedOnly?'Sản phẩm đã lưu':''
  ].filter(Boolean);
  document.getElementById('filterStatus').hidden=!labels.length;
  document.getElementById('filterDescription').textContent=labels.join(' · ');
  document.getElementById('mobileGroupLabel').textContent=activeGroup==='all'?'Tất cả nhóm':GROUPS.labelFor(activeGroup);
  document.getElementById('departmentToggle').classList.toggle('has-selection',activeDepartment!=='all');
  document.getElementById('departmentToggle').setAttribute('aria-label',activeDepartment==='all'?'Lọc theo khoa':`Lọc theo khoa, đang chọn ${DEPARTMENTS.labelFor(activeDepartment)}`);
  document.getElementById('groupToggle').classList.toggle('has-selection',activeGroup!=='all');
  document.getElementById('groupToggle').setAttribute('aria-label',activeGroup==='all'?'Nhóm sản phẩm':`Nhóm sản phẩm, đang chọn ${GROUPS.labelFor(activeGroup)}`);
  const filterCount=countActiveFilters();
  const badge=document.getElementById('activeFilterCount');
  if(badge){badge.textContent=filterCount;badge.hidden=filterCount===0;}
  const resetBtn=document.getElementById('sidebarReset');
  if(resetBtn) resetBtn.hidden=filterCount===0 && !query;
  const inStockA=document.getElementById('filterInStockOnly');
  const inStockB=document.getElementById('toolbarInStock');
  if(inStockA) inStockA.checked=inStockOnly;
  if(inStockB) inStockB.checked=inStockOnly;
  renderSidebarWarehouses();
  renderSidebarBrands();
  renderFeaturedBrandsRail();
  syncSavedUi();
  updatePageHeading(resultCount);
}

/* Order Form & Direct Ordering */
function selectedShippingFromAccount(account){
  if(!account) return null;
  const list=Array.isArray(account.shippingAddresses)&&account.shippingAddresses.length?account.shippingAddresses:[];
  const sel=document.getElementById('orderShippingSelect');
  const chosenId=sel&&!sel.hidden?sel.value:'';
  return (chosenId?list.find(a=>a.id===chosenId):null)||list.find(a=>a.isDefault)||list[0]||{
    id:'default',name:account.name,phone:account.phone,address:account.address,ward:account.ward,province:account.province
  };
}
function refreshOrderForm(){
  const enabled=Boolean(CONFIG.ORDER_API_URL);
  const account=window.AntinAccount?.profile;
  document.getElementById('directOrderForm').hidden=!enabled;
  document.getElementById('sendOrder').hidden=!enabled;
  document.getElementById('sendOrder').disabled=orderSending || orderSubmitted || !cartRows(true).length;
  document.getElementById('sendOrder').textContent=orderSending?'Đang gửi yêu cầu…':orderSubmitted?'Đã gửi yêu cầu':account?'Gửi yêu cầu đặt hàng':'Đăng nhập để gửi đơn';
  document.getElementById('newOrder').hidden=!orderSubmitted;
  document.getElementById('editOrderAccount').disabled=orderSending;
  const shipList=Array.isArray(account?.shippingAddresses)?account.shippingAddresses:[];
  const sel=document.getElementById('orderShippingSelect');
  const selLabel=document.getElementById('orderShippingSelectLabel');
  if(sel&&selLabel){
    if(account&&shipList.length>1){
      const prevVal=sel.value;
      sel.replaceChildren(...shipList.map(a=>new Option(`${a.isDefault?'[Mặc định] ':''}${a.name} — ${[a.address,a.ward,a.province].filter(Boolean).join(', ')}`,a.id)));
      sel.value=shipList.some(a=>a.id===prevVal)?prevVal:(shipList.find(a=>a.isDefault)?.id||shipList[0].id);
      sel.hidden=false;selLabel.hidden=false;sel.disabled=orderSending;
    }else{
      sel.hidden=true;selLabel.hidden=true;
    }
  }
  const chosen=selectedShippingFromAccount(account);
  document.getElementById('customerName').value=chosen?.name||account?.name||'';
  document.getElementById('customerPhone').value=chosen?.phone||account?.phone||'';
  document.getElementById('orderAccountNote').textContent=account?'Đơn sẽ được gửi bằng thông tin doanh nghiệp & giao hàng trong tài khoản của bạn.':'Vui lòng đăng nhập hoặc đăng ký tài khoản doanh nghiệp để gửi yêu cầu đặt hàng.';
  const bizNote=document.getElementById('orderBusinessNote');
  if(bizNote){
    const biz=account?.business;
    if(account&&biz?.businessName){
      bizNote.hidden=false;
      bizNote.textContent=`Đơn vị: ${[biz.entityType,biz.businessName,biz.taxCode?`MST ${biz.taxCode}`:''].filter(Boolean).join(' · ')}`;
    }else bizNote.hidden=true;
  }
  const invNote=document.getElementById('orderInvoiceNote');
  if(invNote){
    const inv=account?.invoice;
    if(account&&inv?.companyName&&inv?.taxCode){
      invNote.hidden=false;
      invNote.textContent=`Xuất HĐ VAT: ${inv.companyName} · MST ${inv.taxCode}`;
    }else invNote.hidden=true;
  }
  document.getElementById('editOrderAccount').hidden=!account;
  document.getElementById('orderAddress').hidden=!account;
  document.getElementById('orderAddress').textContent=chosen?[chosen.address,chosen.ward,chosen.province].filter(Boolean).join(', '):'';
  document.querySelector('.cart-products').inert=orderSending;
  document.getElementById('customerName').disabled=orderSending;
  document.getElementById('customerPhone').disabled=orderSending;
  if(orderSending){
    document.getElementById('deleteCart').disabled=true;
    document.getElementById('checkoutCart').disabled=true;
  }
  if(enabled) document.getElementById('checkoutCart').textContent='Liên hệ Zalo';
}
function resetOrderFeedback(){
  if(orderSending) return;
  if(orderSubmitted){
    memoryOrderAttempt=null;
    try{sessionStorage.removeItem('antin-order-attempt-v1');}catch{}
  }
  orderSubmitted=false;
  document.getElementById('orderFeedback').textContent='';
  refreshOrderForm();
}
async function orderAttempt(payload){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(payload)));
  const fingerprint=[...new Uint8Array(bytes)].map(n=>n.toString(16).padStart(2,'0')).join('');
  let saved=memoryOrderAttempt;
  try{saved=JSON.parse(sessionStorage.getItem('antin-order-attempt-v1'))||saved;}catch{}
  if(saved?.fingerprint!==fingerprint || !/^[a-f0-9-]{36}$/i.test(saved?.requestId||'')){
    const rand=crypto.getRandomValues(new Uint8Array(16));rand[6]=(rand[6]&15)|64;rand[8]=(rand[8]&63)|128;
    const hex=[...rand].map(n=>n.toString(16).padStart(2,'0')).join('');
    saved={fingerprint,requestId:[hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-')};
  }
  memoryOrderAttempt=saved;
  try{sessionStorage.setItem('antin-order-attempt-v1',JSON.stringify(saved));}catch{}
  return saved.requestId;
}
async function sendDirectOrder(event){
  event.preventDefault();
  if(orderSending || orderSubmitted || !CONFIG.ORDER_API_URL) return;
  await window.AntinAccount?.ready;
  if(orderSending || orderSubmitted) return;
  const rows=cartRows(true),feedback=document.getElementById('orderFeedback');
  if(!rows.length) return;
  if(!window.AntinAccount?.profile){window.AntinAccount?.open('login');return;}
  if(rows.length>50){
    feedback.dataset.error='true';
    feedback.textContent='Mỗi yêu cầu tối đa 50 loại sản phẩm. Vui lòng bỏ chọn bớt sản phẩm và gửi thành nhiều đơn.';
    return;
  }
  const account=window.AntinAccount.profile;
  const chosenShip=selectedShippingFromAccount(account);
  const customer={name:chosenShip?.name||account.name,phone:chosenShip?.phone||account.phone,address:[chosenShip?.address||account.address,chosenShip?.ward||account.ward,chosenShip?.province||account.province].filter(Boolean).join(', ')};
  feedback.dataset.error='true';
  if(customer.name.length<2 || !/^(?:0|\+84)[0-9]{9}$/.test(customer.phone)){
    feedback.textContent='Vui lòng nhập tên và số điện thoại Việt Nam hợp lệ.';return;
  }
  if(rows.some(row=>!row.product.productId)){
    feedback.textContent='Một sản phẩm cần được kiểm tra mã. Vui lòng chọn Liên hệ Zalo để được hỗ trợ.';return;
  }
  const shippingAddressId=chosenShip?.id&&chosenShip.id!=='default'?chosenShip.id:'';
  const payload={customer,accountId:window.AntinAccount.profile.id,...(shippingAddressId?{shippingAddressId}:{}),items:rows.map(row=>({productId:String(row.product.productId),quantity:row.quantity})).sort((a,b)=>a.productId.localeCompare(b.productId))};
  orderSending=true;refreshOrderForm();feedback.dataset.error='false';feedback.textContent='Đang gửi danh sách đến An Tín Pharma…';
  let requestId='';
  const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),180000);
  try{
    requestId=await orderAttempt(payload);
    const response=await fetch(CONFIG.ORDER_API_URL,{
      method:'POST',headers:{'Content-Type':'application/json',...window.AntinAccount.headers()},body:JSON.stringify({requestId,...payload}),signal:controller.signal,credentials:window.AntinAccount?.credentials?.()||'omit',redirect:'error'
    });
    const result=await response.json().catch(()=>({}));
    if(!response.ok || result.ok!==true || result.requestId!==requestId){
      if(response.status===401){window.AntinAccount.expire();window.AntinAccount.open('login');}
      feedback.dataset.error='true';
      feedback.textContent=(typeof result.error==='string'?result.error:'Chưa xác nhận gửi thành công. Vui lòng liên hệ Zalo để kiểm tra.')+(result.uncertain||response.status>=500?` Mã yêu cầu: ${requestId}`:'');
      return;
    }
    orderSubmitted=true;
    feedback.textContent=`Đã gửi yêu cầu đến An Tín Pharma. Mã: ${requestId}. Chúng tôi sẽ liên hệ số ${customer.phone} để xác nhận. Bạn không cần sao chép hoặc gửi lại qua Zalo.`;
  }catch{
    feedback.dataset.error='true';
    feedback.textContent=`Chưa xác nhận được kết quả gửi. Bạn có thể thử lại cùng nội dung hoặc liên hệ Zalo để kiểm tra.${requestId?` Mã yêu cầu: ${requestId}`:''}`;
  }finally{
    clearTimeout(timeout);
    orderSending=false;refreshOrderForm();
    ['deleteCart','checkoutCart'].forEach(id=>document.getElementById(id).disabled=!cartRows(true).length);
  }
}
function openCart(){
  renderCart();
  document.getElementById('cartDialog').showModal();
  document.body.classList.add('cart-open');
}
function closeCart(){
  document.getElementById('cartDialog').close();
}
async function copyOrder(){
  if(!window.AntinAccount?.profile){window.AntinAccount?.open('login');return false;}
  if(PRIVATE_PRICES && priceState!=='ready'){
    document.getElementById('cartFeedback').textContent=priceState==='error'
      ? 'Chưa tải được bảng giá. Vui lòng bấm Thử lại trước khi sao chép.'
      : 'Đang tải bảng giá, vui lòng đợi giây lát rồi thử lại.';
    return false;
  }
  const text=orderText(cartRows(true));
  if(!text) return false;
  let copied=false;
  try{
    if(navigator.clipboard?.writeText){
      await navigator.clipboard.writeText(text);
      copied=true;
    }
  }catch{}
  if(!copied){
    document.getElementById('orderPreview').open=true;
    const field=document.getElementById('orderMessage');
    field.focus(); field.select();
    try{ copied=document.execCommand('copy'); }catch{}
  }
  document.getElementById('cartFeedback').textContent=copied
    ? 'Đã sao chép danh sách. Hãy dán vào Zalo và gửi cho An Tín Pharma.'
    : 'Chưa sao chép được tự động. Hãy sao chép nội dung trong ô phía trên rồi dán vào Zalo.';
  return copied;
}

/* Search & Product Grid Rendering */
function getSearchHay(p){
  let hay=productSearchTerms.get(p);
  if(hay===undefined){
    hay=stripAccents([p.name,p.brand,p.productId,p.active,p.spec,p.indication,p.category,GROUPS.groupFor(p).label].join(' ')).toLowerCase();
    productSearchTerms.set(p,hay);
  }
  return hay;
}
function renderSearchSuggest(){
  const box=document.getElementById('searchSuggest');
  const input=document.getElementById('searchInput');
  const clearBtn=document.getElementById('searchClear');
  const q=input.value.trim();
  if(clearBtn) clearBtn.hidden=!q;
  if(!box) return;
  if(q.length<2){box.hidden=true;box.innerHTML='';return;}
  const needle=stripAccents(q).toLowerCase();
  const hits=visibleProducts().filter(p=>getSearchHay(p).includes(needle));
  if(!hits.length){
    box.innerHTML=`<div class="suggest-empty">Không tìm thấy sản phẩm cho “${esc(q)}”</div>`;
    box.hidden=false;
    return;
  }
  const top=hits.slice(0,6);
  box.innerHTML=top.map(p=>{
    const key=productKey(p);
    const resolved=resolvedPriceText(p);
    const priceLabel=resolved!==null?esc(resolved):'🔒 Đăng nhập để xem giá';
    return `<button type="button" class="suggest-item" role="option" data-open-detail="${esc(key)}">
      <span class="suggest-thumb">${productImage(p,false,true)}</span>
      <span class="suggest-info">
        <span class="suggest-title">${esc(p.name)}</span>
        <span class="suggest-sub"><span>${priceLabel}</span>${p.brand?`<span class="suggest-brand">· ${esc(p.brand)}</span>`:''}</span>
      </span>
      <span class="suggest-chevron" aria-hidden="true">›</span>
    </button>`;
  }).join('')+`<button type="button" class="suggest-footer" id="suggestSeeAll">Xem tất cả ${hits.length} kết quả cho “${esc(q)}”</button>`;
  box.hidden=false;
}
function hideSearchSuggest(){
  const box=document.getElementById('searchSuggest');
  if(box) box.hidden=true;
}

function renderProducts(){
  const q=document.getElementById('searchInput').value.trim();
  const needle=stripAccents(q).toLowerCase();
  const candidates=products.filter(p=>{
    if(!p.visible) return false;
    if(activeCategory!=='Tất cả' && p.category!==activeCategory) return false;
    if(activeWarehouse!=='all' && !warehouseMatches(p,activeWarehouse)) return false;
    if(activeBrand!=='all' && p.brand!==activeBrand) return false;
    if(inStockOnly && p.availability==='out_of_stock') return false;
    if(savedOnly && !savedKeys.has(productKey(p))) return false;
    if(needle && !getSearchHay(p).includes(needle)) return false;
    return true;
  });
  const filtered=candidates.filter(p=>GROUPS.matches(p,activeGroup)&&DEPARTMENTS.matches(p,activeDepartment));
  if(sortBy==='name-asc') filtered.sort((a,b)=>a.name.localeCompare(b.name,'vi'));
  else if(sortBy==='name-desc') filtered.sort((a,b)=>b.name.localeCompare(a.name,'vi'));
  else if(sortBy==='in-stock') filtered.sort((a,b)=>(a.availability==='out_of_stock'?1:0)-(b.availability==='out_of_stock'?1:0));

  document.querySelector('.catalogue-results').classList.toggle('is-searching',Boolean(q));
  refreshGroupFilters(candidates,filtered.length);
  const grid=document.getElementById('productGrid');
  matchingProducts=filtered;
  renderedProductCount=0;
  grid.innerHTML='';
  document.getElementById('loadMoreProducts').hidden=!filtered.length;
  document.getElementById('productProgress').textContent='';
  if(!filtered.length){
    grid.innerHTML=`<div class="empty"><strong>Không tìm thấy sản phẩm phù hợp</strong>Bạn có thể xóa bớt bộ lọc hoặc thử từ khóa khác.</div>`;
    return;
  }
  appendProducts();
}

function appendProducts(){
  const batch=matchingProducts.slice(renderedProductCount,renderedProductCount+PRODUCT_BATCH_SIZE);
  if(!batch.length)return;
  const eagerCount=window.matchMedia('(max-width:640px)').matches?4:6;
  document.getElementById('productGrid').insertAdjacentHTML('beforeend',batch.map((p,index)=>{
    const key=productKey(p);
    const out=p.availability==='out_of_stock';
    const isSaved=savedKeys.has(key);
    const groupLabel=GROUPS.groupFor(p).label;
    const pos=renderedProductCount+index;
    const imgPriority=pos<2?'high':pos<eagerCount?'eager':false;
    return `<article class="card ${cart.has(key)?'in-cart':''}">
      <div class="product-img">
        <button type="button" class="product-img-trigger" data-open-detail="${esc(key)}" aria-label="Xem chi tiết ${esc(p.name)}">
          ${productImage(p,imgPriority)}
        </button>
        ${out?'<span class="stock-badge">Hết hàng</span>':''}
        <button type="button" class="wishlist-btn" data-wishlist-key="${esc(key)}" aria-pressed="${isSaved}" aria-label="Lưu ${esc(p.name)}" title="${isSaved?'Bỏ khỏi danh sách đã lưu':'Lưu sản phẩm'}">
          <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><use href="#ic-heart"/></svg>
        </button>
      </div>
      <div class="card-body">
        <button type="button" class="card-title-btn" data-open-detail="${esc(key)}">
          <h3 title="${esc(p.name)}">${esc(p.name)}</h3>
        </button>
        <div class="product-tags">
          ${p.category?`<span class="product-category-badge" data-category-kind="${categoryKind(p.category)}">${esc(p.category)}</span>`:''}
          ${groupLabel&&groupLabel!=='Chưa phân nhóm'?`<span class="product-group-label" title="${esc(groupLabel)}">${esc(groupLabel)}</span>`:''}
        </div>
        <div class="price-slot" data-price-key="${esc(key)}">${priceSlotMarkup(p)}</div>
        ${warehouseStatusMarkup(p,false)}
        <div class="brand-row">
          ${p.brand?`<button type="button" class="brand-link" data-brand="${esc(p.brand)}" title="Lọc hãng ${esc(p.brand)}"><svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><use href="#ic-pill"/></svg><span>${esc(p.brand)}</span></button>`:'<span></span>'}
          <button type="button" class="detail-mini-btn" data-open-detail="${esc(key)}">Chi tiết</button>
        </div>
      </div>
      <div class="card-action-bar">${quantityControl(p,'card')}</div>
    </article>`;
  }).join(''));
  renderedProductCount+=batch.length;
  document.getElementById('loadMoreProducts').hidden=renderedProductCount>=matchingProducts.length;
  document.getElementById('productProgress').textContent=`Hiển thị ${renderedProductCount.toLocaleString('vi-VN')} / ${matchingProducts.length.toLocaleString('vi-VN')} sản phẩm`;
}

/* Product Quick-View / Detail Modal (BanThuocSi PDP) */
function openProductDetail(key){
  const p=findProduct(key);
  if(!p) return;
  detailProductKey=key;
  hideSearchSuggest();
  const dialog=document.getElementById('productDetailDialog');
  const body=document.getElementById('productDetailBody');
  const out=p.availability==='out_of_stock';
  const group=GROUPS.groupFor(p);
  const depts=DEPARTMENTS.departmentsFor(p);
  const fullImg=safeImageUrl(p.image)||safeImageUrl(p.imageRetina)||safeImageUrl(p.imageThumb);
  body.innerHTML=`
    <div class="pdp-grid">
      <div class="pdp-media" id="pdpMedia" title="Bấm để phóng to / thu nhỏ ảnh">
        ${fullImg?`<img src="${esc(fullImg)}" alt="${esc(p.name)}" decoding="async">`:'<span class="image-placeholder">Ảnh sản phẩm đang cập nhật</span>'}
        ${out?'<span class="stock-badge" style="position:absolute;left:12px;top:12px">Hết hàng</span>':''}
        ${fullImg?'<span class="pdp-zoom-hint">Bấm ảnh để phóng to</span>':''}
      </div>
      <div class="pdp-info">
        <div class="pdp-meta-line">
          ${p.category?`<span class="product-category-badge" data-category-kind="${categoryKind(p.category)}">${esc(p.category)}</span>`:''}
          ${p.brand?`<button type="button" class="pdp-brand-chip" data-brand="${esc(p.brand)}" data-close-detail>${esc(p.brand)}</button>`:''}
          ${p.productId?`<span style="color:var(--ink-500)">Mã SP: ${esc(p.productId)}</span>`:''}
        </div>
        <h2 class="pdp-title" id="detailTitle">${esc(p.name)}</h2>
        <div class="pdp-price-row">
          <div class="price-slot" data-price-key="${esc(key)}">${priceSlotMarkup(p)}</div>
          ${warehouseStatusMarkup(p,true)}
        </div>
        <div class="pdp-spec-card">
          <h3>Thông tin sản phẩm</h3>
          <dl class="pdp-spec-rows">
            ${p.warehouses?`<div class="pdp-spec-row"><dt>Tình trạng 2 kho</dt><dd>Kho Đà Nẵng: <strong>${!out&&p.warehouses.dn==='in_stock'?'Còn hàng':'Hết hàng'}</strong> · Kho BD: <strong>${!out&&p.warehouses.bd==='in_stock'?'Còn hàng':'Hết hàng'}</strong></dd></div>`:''}
            <div class="pdp-spec-row"><dt>Phân loại</dt><dd>${esc(p.category||'Đang cập nhật')}</dd></div>
            <div class="pdp-spec-row"><dt>Hoạt chất</dt><dd>${esc(p.active||'Đang cập nhật')}</dd></div>
            <div class="pdp-spec-row"><dt>Chỉ định</dt><dd>${esc(p.indication||'Đang cập nhật')}</dd></div>
            <div class="pdp-spec-row"><dt>Quy cách</dt><dd>${esc(p.spec||'Đang cập nhật')}</dd></div>
            <div class="pdp-spec-row"><dt>Nhà sản xuất</dt><dd>${esc(p.brand||'Đang cập nhật')}</dd></div>
            ${group&&group.id!=='unassigned'?`<div class="pdp-spec-row"><dt>Nhóm sản phẩm</dt><dd>${esc(group.label)}</dd></div>`:''}
            ${depts.length?`<div class="pdp-spec-row"><dt>Chuyên khoa</dt><dd>${depts.map(d=>esc(d.label)).join(', ')}</dd></div>`:''}
          </dl>
        </div>
        <div class="pdp-actions">
          ${out?'':quantityControl(p)}
          <button type="button" class="btn pdp-contact-zalo" data-contact="Zalo" data-key="${esc(key)}">Tư vấn Zalo OA</button>
          <button type="button" class="btn pdp-contact-fb" data-contact="Facebook" data-key="${esc(key)}">Nhắn Facebook</button>
        </div>
        <div class="pdp-trust">
          <span>✓ Hàng chính hãng minh bạch</span>
          <span>✓ Cập nhật bảng giá hằng ngày</span>
          <span>✓ Xác nhận nhanh qua Zalo OA</span>
        </div>
      </div>
    </div>
  `;
  const media=document.getElementById('pdpMedia');
  if(media && fullImg){
    media.addEventListener('click',()=>media.classList.toggle('is-zoomed'));
  }
  if(!dialog.open) dialog.showModal();
  document.body.classList.add('service-open');
}
function closeProductDetail(){
  const dialog=document.getElementById('productDetailDialog');
  if(dialog.open) dialog.close();
}
document.getElementById('closeProductDetail').addEventListener('click',closeProductDetail);
document.getElementById('productDetailDialog').addEventListener('click',event=>{
  if(event.target===event.currentTarget) closeProductDetail();
});
document.getElementById('productDetailDialog').addEventListener('close',()=>{
  detailProductKey=null;
  if(!document.getElementById('orderHistoryDialog').open && !document.getElementById('feedbackDialog').open){
    document.body.classList.remove('service-open');
  }
});

/* Load More & Infinite Scroll */
const loadMoreProducts=document.getElementById('loadMoreProducts');
loadMoreProducts.addEventListener('click',()=>{
  const firstNewIndex=renderedProductCount;
  appendProducts();
  if(loadMoreProducts.hidden){
    const card=document.querySelectorAll('#productGrid .card')[firstNewIndex];
    if(card){card.tabIndex=-1;card.focus({preventScroll:true});}
  }
});
let suppressInfiniteScrollUntil=0;
if('IntersectionObserver' in window){
  new IntersectionObserver(entries=>{
    if(Date.now()<suppressInfiniteScrollUntil)return;
    if(entries.some(entry=>entry.isIntersecting)&&!loadMoreProducts.hidden)appendProducts();
  },{rootMargin:'600px 0px'}).observe(loadMoreProducts);
}

function contact(name,channel){
  if(channel==='Zalo' && CONFIG.ZALO_URL){
    window.open(CONFIG.ZALO_URL,'_blank','noopener,noreferrer');
    return;
  }
  if(channel==='Facebook' && CONFIG.FACEBOOK_URL){
    window.open(CONFIG.FACEBOOK_URL,'_blank','noopener,noreferrer');
    return;
  }
  alert(`Kênh ${channel} chưa được cấu hình. Sản phẩm đang hỏi: “${name}”.`);
}

/* Catalog Overlay (Seller Center Realtime Sync) */
function applyCatalogOverlay(baseList,overlayItems){
  if(!overlayItems || typeof overlayItems!=='object') return baseList;
  const seen=new Set();
  const merged=baseList.map(base=>{
    const id=String(base.productId);
    seen.add(id);
    const over=overlayItems[id];
    if(!over) return base;
    const next={...base};
    if(over.visible!==undefined) next.visible=over.visible!==false;
    // Stock availability & 2-warehouse status ALWAYS come from Kho Bình Dương (BD) & Kho Đà Nẵng (MISA - BD) calculation.
    for(const field of ['name','brand','category','spec','active','indication']){
      if(over[field]) next[field]=over[field];
    }
    if(over.image){
      if(over.image!==base.image){
        next.image=over.image;
        next.imageThumb=over.imageThumb||'';
        next.imageRetina=over.imageRetina||'';
      }else{
        if(over.imageThumb) next.imageThumb=over.imageThumb;
        if(over.imageRetina) next.imageRetina=over.imageRetina;
      }
    }
    if(over.group) next.group=over.group;
    if(Array.isArray(over.departments)&&over.departments.length) next.departments=over.departments;
    return next;
  });
  const custom=[];
  for(const over of Object.values(overlayItems)){
    const id=String(over?.productId||'');
    if(!id||seen.has(id)||over.mode!=='custom') continue;
    const avail=over.availability||'in_stock';
    const item={
      productId:id,
      name:over.name||'Đang cập nhật',
      brand:over.brand||'',
      category:over.category||'Khác',
      spec:over.spec||'',
      active:over.active||'',
      indication:over.indication||'',
      image:over.image||'',
      imageThumb:over.imageThumb||'',
      imageRetina:over.imageRetina||'',
      visible:over.visible!==false,
      availability:avail,
    };
    if(over.warehouses && typeof over.warehouses==='object'){
      item.warehouses={
        dn:over.warehouses.dn==='in_stock'||over.warehouses.dn==='out_of_stock'?over.warehouses.dn:(avail==='in_stock'?'in_stock':'out_of_stock'),
        bd:over.warehouses.bd==='in_stock'||over.warehouses.bd==='out_of_stock'?over.warehouses.bd:'out_of_stock',
      };
    }else if(avail==='in_stock'){
      item.warehouses={dn:'in_stock',bd:'out_of_stock'};
    }else{
      item.warehouses={dn:'out_of_stock',bd:'out_of_stock'};
    }
    if(over.group) item.group=over.group;
    if(Array.isArray(over.departments)&&over.departments.length) item.departments=over.departments;
    custom.push(item);
  }
  custom.sort((a,b)=>(overlayItems[b.productId]?.updatedAt||'').localeCompare(overlayItems[a.productId]?.updatedAt||''));
  return [...custom,...merged];
}
function readCachedOverlay(){
  try{
    const raw=sessionStorage.getItem(OVERLAY_CACHE_KEY);
    if(!raw) return null;
    const parsed=JSON.parse(raw);
    if(!parsed || typeof parsed!=='object' || Date.now()-Number(parsed.ts||0)>OVERLAY_CACHE_MAX_AGE) return null;
    return parsed;
  }catch{return null;}
}
function writeCachedOverlay(data){
  try{
    sessionStorage.setItem(OVERLAY_CACHE_KEY,JSON.stringify({
      ts:Date.now(),
      banners:Array.isArray(data.banners)?data.banners:[],
      bannersIntervalSec:normalizeBannerSec(data.bannersIntervalSec),
      items:data.items && typeof data.items==='object'?data.items:{},
    }));
  }catch{}
}
async function loadCatalogOverlay(){
  if(!CONFIG.ORDER_API_URL) return;
  const url=new URL('/catalog/overlay',CONFIG.ORDER_API_URL).href;
  for(let attempt=0;attempt<2;attempt++){
    try{
      const res=await fetch(url,{credentials:'omit',signal:AbortSignal.timeout(8000)});
      if(!res.ok){
        if(attempt===0 && res.status>=500){ await new Promise(r=>setTimeout(r,800)); continue; }
        return;
      }
      const data=await res.json();
      if(data?.ok!==true) return;
      writeCachedOverlay(data);
      let bannersChanged=false;
      const nextSec=normalizeBannerSec(data.bannersIntervalSec);
      if(Array.isArray(data.banners)){
        const nextBannersKey=JSON.stringify({b:data.banners,s:nextSec});
        if(nextBannersKey!==lastOverlayBannersKey && (data.banners.length || customBanners.length || nextSec!==bannerIntervalSec)){
          lastOverlayBannersKey=nextBannersKey;
          customBanners=data.banners;
          bannerIntervalSec=nextSec;
          bannersChanged=true;
        }
      }else if(nextSec!==bannerIntervalSec){
        bannerIntervalSec=nextSec;
        bannersChanged=true;
      }
      const hasItems=data.items && typeof data.items==='object' && Object.keys(data.items).length>0;
      const nextItemsKey=hasItems?JSON.stringify(data.items):'';
      if(hasItems && nextItemsKey!==lastOverlayItemsKey){
        lastOverlayItemsKey=nextItemsKey;
        const base=Array.isArray(window.ANTIN_PRODUCTS)?window.ANTIN_PRODUCTS.map(p=>({...p})):[];
        setProducts(applyCatalogOverlay(base,data.items));
        if(!cartTouched) cart=restoreCart();
        savedKeys=restoreSaved();
        rebuildCategories(); renderCategories(); renderGroups(); renderDepartments();
        renderBrandAds();
        renderProducts(); renderCart();
      }else if(bannersChanged){
        renderBrandAds();
      }
      return;
    }catch{
      if(attempt===0){ await new Promise(r=>setTimeout(r,800)); continue; }
    }
  }
}
async function loadProducts(){
  const base=Array.isArray(window.ANTIN_PRODUCTS)?window.ANTIN_PRODUCTS.map(p=>({...p})):[];
  const cachedOverlay=readCachedOverlay();
  if(cachedOverlay){
    bannerIntervalSec=normalizeBannerSec(cachedOverlay.bannersIntervalSec);
    if(Array.isArray(cachedOverlay.banners) && cachedOverlay.banners.length){
      customBanners=cachedOverlay.banners;
      lastOverlayBannersKey=JSON.stringify({b:cachedOverlay.banners,s:bannerIntervalSec});
    }
    if(cachedOverlay.items && typeof cachedOverlay.items==='object' && Object.keys(cachedOverlay.items).length){
      lastOverlayItemsKey=JSON.stringify(cachedOverlay.items);
      setProducts(applyCatalogOverlay(base,cachedOverlay.items));
    }else{
      setProducts(base);
    }
  }else{
    setProducts(base);
  }
  savedKeys=restoreSaved();
  rebuildCategories(); renderCategories(); renderGroups(); renderDepartments();
  renderBrandAds();
}

/* Header Popovers, Mega Menu, Mobile Filter Sheet & Mobile Menu Drawer */
function closeFilterMenu(restoreFocus=false){
  const toggle=openFilterToggle;
  if(!toggle)return;
  document.getElementById(toggle.getAttribute('aria-controls')).hidden=true;
  toggle.setAttribute('aria-expanded','false');
  openFilterToggle=null;
  document.getElementById('filterBackdrop').hidden=true;
  document.body.classList.remove('filters-open');
  if(restoreFocus)toggle.focus({preventScroll:true});
}
function openFilterMenu(toggle){
  closeFilterMenu();
  hideSearchSuggest();
  openFilterToggle=toggle;
  const panel=document.getElementById(toggle.getAttribute('aria-controls'));
  panel.hidden=false;
  panel.scrollTop=0;
  toggle.setAttribute('aria-expanded','true');
  if(toggle.id==='categoryMegaToggle'){
    megaActiveCategory=activeCategory;
    renderMegaMenu();
  }else if(toggle.id==='groupToggle' || toggle.id==='departmentToggle'){
    syncFacetCounts(true);
  }
  updateHeaderHeight();
  document.getElementById('filterBackdrop').hidden=false;
  document.body.classList.add('filters-open');
}

function openFilterSheet(){
  closeMobileNav();
  document.getElementById('filterSidebar').classList.add('is-open');
  document.getElementById('sheetBackdrop').hidden=false;
  document.body.classList.add('drawer-open');
}
function closeFilterSheet(){
  document.getElementById('filterSidebar').classList.remove('is-open');
  if(document.getElementById('mobileNavDrawer').hidden){
    document.getElementById('sheetBackdrop').hidden=true;
    document.body.classList.remove('drawer-open');
  }
}
function openMobileNav(){
  closeFilterSheet();
  hideSearchSuggest();
  document.getElementById('mobileNavDrawer').hidden=false;
  document.getElementById('mobileMenuToggle').setAttribute('aria-expanded','true');
  document.getElementById('sheetBackdrop').hidden=false;
  document.body.classList.add('drawer-open');
}
function closeMobileNav(){
  document.getElementById('mobileNavDrawer').hidden=true;
  document.getElementById('mobileMenuToggle').setAttribute('aria-expanded','false');
  if(!document.getElementById('filterSidebar').classList.contains('is-open')){
    document.getElementById('sheetBackdrop').hidden=true;
    document.body.classList.remove('drawer-open');
  }
}
function syncMobileNavAuth(){
  const box=document.getElementById('mobileNavAuth');
  if(!box) return;
  const profile=window.AntinAccount?.profile;
  if(profile){
    box.innerHTML=`<button type="button" class="btn mobile-auth-solid" style="grid-column:1/-1" data-mobile-auth="profile">Tài khoản: ${esc(profile.name)}</button>`;
  }else{
    box.innerHTML=`<button type="button" class="btn mobile-auth-outline" data-mobile-auth="login">Đăng nhập</button><button type="button" class="btn mobile-auth-solid" data-mobile-auth="register">Đăng ký</button>`;
  }
}

document.querySelectorAll('.filter-toggle').forEach(toggle=>{
  toggle.addEventListener('click',()=>openFilterToggle===toggle?closeFilterMenu():openFilterMenu(toggle));
  toggle.addEventListener('keydown',event=>{
    if(event.key!=='ArrowDown')return;
    event.preventDefault();
    openFilterMenu(toggle);
    const panel=document.getElementById(toggle.getAttribute('aria-controls'));
    const selected=panel.querySelector('.group-button[aria-pressed="true"], .mega-cat-btn.is-active');
    if(selected){
      for(let parent=selected.parentElement;parent&&parent!==panel;parent=parent.parentElement){
        if(parent.tagName==='DETAILS')parent.open=true;
      }
      selected.focus({preventScroll:true});
      selected.scrollIntoView({block:'nearest',behavior:'instant'});
    }
  });
});
document.querySelectorAll('[data-close-filter]').forEach(button=>button.addEventListener('click',()=>closeFilterMenu(true)));
document.getElementById('filterBackdrop').addEventListener('click',()=>closeFilterMenu());
document.getElementById('openFilterSheet').addEventListener('click',openFilterSheet);
document.getElementById('closeFilterSheet').addEventListener('click',closeFilterSheet);
document.getElementById('applyFilterSheet').addEventListener('click',()=>{closeFilterSheet();revealSearchResults();});
document.getElementById('mobileMenuToggle').addEventListener('click',()=>{
  if(document.getElementById('mobileNavDrawer').hidden) openMobileNav();
  else closeMobileNav();
});
document.getElementById('closeMobileNav').addEventListener('click',closeMobileNav);
document.getElementById('mobileNavOpenFilter').addEventListener('click',()=>{closeMobileNav();openFilterSheet();});
document.getElementById('sheetBackdrop').addEventListener('click',()=>{closeFilterSheet();closeMobileNav();});

document.getElementById('megaCategoryList').addEventListener('mouseover',event=>{
  const btn=event.target.closest('[data-mega-cat]');
  if(btn && btn.dataset.megaCat!==megaActiveCategory){
    megaActiveCategory=btn.dataset.megaCat;
    document.querySelectorAll('#megaCategoryList .mega-cat-btn').forEach(el=>{
      el.classList.toggle('is-active',el.dataset.megaCat===megaActiveCategory);
    });
    renderMegaPreview(megaActiveCategory);
  }
});
for(const panelId of ['groupPanel','departmentPanel']){
  document.getElementById(panelId)?.addEventListener('toggle',event=>{
    if(event.currentTarget.open) syncFacetCounts(true);
  });
}
document.getElementById('megaCategoryList').addEventListener('click',event=>{
  const btn=event.target.closest('[data-mega-cat]');
  if(btn) selectCategory(btn.dataset.megaCat);
});
document.getElementById('megaCategoryPreview').addEventListener('click',event=>{
  const grpBtn=event.target.closest('[data-mega-pick-group]');
  if(grpBtn){
    activeCategory=grpBtn.dataset.megaParentCat||'Tất cả';
    activeGroup=grpBtn.dataset.megaPickGroup;
    closeFilterMenu();renderCategories();renderProducts();revealSearchResults();return;
  }
  const brBtn=event.target.closest('[data-mega-pick-brand]');
  if(brBtn){
    activeCategory=brBtn.dataset.megaParentCat||'Tất cả';
    activeBrand=brBtn.dataset.megaPickBrand;
    closeFilterMenu();renderCategories();renderProducts();revealSearchResults();return;
  }
});

document.addEventListener('click',event=>{
  if(openFilterToggle&&!event.target.closest('.filter-bar'))closeFilterMenu();
  if(!event.target.closest('.search-wrap')) hideSearchSuggest();
});
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'){
    if(openFilterToggle){event.preventDefault();closeFilterMenu(true);}
    hideSearchSuggest();
    closeFilterSheet();
    closeMobileNav();
  }
});

function resetAllFilters({focusSearch=false,scroll=true,scrollTop=false}={}){
  activeGroup='all';activeDepartment='all';activeCategory='Tất cả';activeBrand='all';activeWarehouse='all';
  inStockOnly=false;savedOnly=false;brandSearchQuery='';
  document.getElementById('searchInput').value='';
  document.getElementById('brandFilterSearch').value='';
  document.getElementById('searchClear').hidden=true;
  hideSearchSuggest();
  closeFilterMenu();
  closeMobileNav();
  clearUrlHash();
  renderCategories();renderProducts();
  if(focusSearch) document.getElementById('searchInput').focus({preventScroll:true});
  if(scrollTop) scrollPageToTop();
  else if(scroll) revealSearchResults();
}

document.querySelectorAll('[data-group-options], [data-department-options]').forEach(element=>element.addEventListener('click',event=>{
  const button=event.target.closest('[data-group], [data-department]');
  if(!button)return;
  if(button.dataset.group!==undefined)activeGroup=button.dataset.group;
  if(button.dataset.department!==undefined)activeDepartment=button.dataset.department;
  closeFilterMenu();
  renderProducts();
  document.querySelector('.catalogue-results').focus({preventScroll:true});
  if(!document.getElementById('filterSidebar').classList.contains('is-open')) revealSearchResults();
}));
document.getElementById('clearFilters').addEventListener('click',()=>resetAllFilters({focusSearch:true}));
document.getElementById('sidebarReset').addEventListener('click',()=>resetAllFilters({scroll:false}));

document.getElementById('brandFilterSearch').addEventListener('input',event=>{
  brandSearchQuery=event.target.value;
  renderSidebarBrands();
});
document.getElementById('toggleMoreBrands').addEventListener('click',()=>{
  showAllBrands=!showAllBrands;
  renderSidebarBrands();
});
document.getElementById('filterInStockOnly').addEventListener('change',event=>{
  inStockOnly=event.target.checked;renderProducts();
});
document.getElementById('toolbarInStock').addEventListener('change',event=>{
  inStockOnly=event.target.checked;renderProducts();
});
document.getElementById('filterSavedOnly').addEventListener('change',event=>{
  savedOnly=event.target.checked;renderProducts();
});
document.getElementById('savedToggle').addEventListener('click',()=>{
  savedOnly=!savedOnly;renderProducts();revealSearchResults();
});
document.getElementById('sortSelect').addEventListener('change',event=>{
  sortBy=event.target.value;renderProducts();
});

/* Sticky Header Height & Scroll Helper */
const searchHeader=document.querySelector('.header');
function updateHeaderHeight(){
  const height=searchHeader.getBoundingClientRect().height;
  document.documentElement.style.setProperty('--header-height',`${height}px`);
  return height;
}
new ResizeObserver(updateHeaderHeight).observe(searchHeader);
function revealSearchResults(){
  const headerHeight=updateHeaderHeight();
  const target=document.querySelector('.catalogue-results');
  if(!target) return;
  window.scrollTo({top:Math.max(0,target.getBoundingClientRect().top+window.scrollY-headerHeight-14),behavior:'instant'});
}
function scrollToSection(sectionId){
  const target=document.getElementById(sectionId);
  if(!target) return;
  closeFilterMenu();
  closeMobileNav();
  suppressInfiniteScrollUntil=Date.now()+1500;
  const headerHeight=updateHeaderHeight();
  const top=Math.max(0,target.getBoundingClientRect().top+window.scrollY-headerHeight-12);
  window.scrollTo({top,behavior:'smooth'});
}

document.getElementById('searchInput').addEventListener('input',event=>{
  if(event.isComposing)return;
  const q=event.target.value.trim();
  const clearBtn=document.getElementById('searchClear');
  if(clearBtn) clearBtn.hidden=!q;
  clearTimeout(suggestDebounceTimer);
  if(q.length<2) hideSearchSuggest();
  else suggestDebounceTimer=setTimeout(renderSearchSuggest,70);
  clearTimeout(searchDebounceTimer);
  searchDebounceTimer=setTimeout(renderProducts,120);
});
document.getElementById('searchInput').addEventListener('focus',()=>{
  if(document.getElementById('searchInput').value.trim().length>=2) renderSearchSuggest();
});
document.getElementById('searchInput').addEventListener('compositionend',()=>{
  clearTimeout(suggestDebounceTimer);
  clearTimeout(searchDebounceTimer);
  renderSearchSuggest();
  renderProducts();
});
document.getElementById('searchClear').addEventListener('click',()=>{
  clearTimeout(suggestDebounceTimer);
  clearTimeout(searchDebounceTimer);
  document.getElementById('searchInput').value='';
  document.getElementById('searchClear').hidden=true;
  hideSearchSuggest();
  renderProducts();
  document.getElementById('searchInput').focus({preventScroll:true});
});
document.getElementById('searchForm').addEventListener('submit',event=>{
  event.preventDefault();
  clearTimeout(suggestDebounceTimer);
  clearTimeout(searchDebounceTimer);
  hideSearchSuggest();
  renderProducts();
  document.getElementById('searchInput').blur();
  revealSearchResults();
});
document.getElementById('year').textContent=new Date().getFullYear();

document.addEventListener('error',event=>{
  if(event.target.matches?.('.product-img img, .cart-image img, .suggest-thumb img, .pdp-media img')){
    const original=event.target.dataset.fullSrc;
    if(original){
      delete event.target.dataset.fullSrc;
      event.target.removeAttribute('srcset');
      event.target.src=original;
      return;
    }
    const placeholder=document.createElement('span');
    placeholder.className='image-placeholder';
    placeholder.textContent='Ảnh đang cập nhật';
    event.target.replaceWith(placeholder);
  }
},true);

document.getElementById('adPrev')?.addEventListener('click',()=>{setAdSlide(activeAdIndex-1);startAdAutoplay();});
document.getElementById('adNext')?.addEventListener('click',()=>{setAdSlide(activeAdIndex+1);startAdAutoplay();});
document.getElementById('adCarousel')?.addEventListener('mouseenter',()=>{adPausedByHover=true;stopAdAutoplay();});
document.getElementById('adCarousel')?.addEventListener('mouseleave',()=>{adPausedByHover=false;startAdAutoplay();});
document.getElementById('adCarousel')?.addEventListener('touchstart',event=>{adTouchStartX=event.touches?.[0]?.clientX||0;},{passive:true});
document.getElementById('adCarousel')?.addEventListener('touchend',event=>{
  const dx=(event.changedTouches?.[0]?.clientX||0)-adTouchStartX;
  if(Math.abs(dx)>=42){setAdSlide(activeAdIndex+(dx<0?1:-1));startAdAutoplay();}
},{passive:true});
document.addEventListener('visibilitychange',()=>{if(document.hidden)stopAdAutoplay();else startAdAutoplay();});

/* Unified Delegated Click Handling */
document.addEventListener('click',event=>{
  const target=event.target.closest('button, a');
  if(!target){
    const slide=event.target.closest('.ad-slide[data-ad-type]');
    if(slide){
      applyBannerAction(slide.dataset.adType,slide.dataset.adVal||'',slide.dataset.adBrand||'');
    }
    return;
  }

  if(target.id==='suggestSeeAll'){
    hideSearchSuggest();
    revealSearchResults();
    return;
  }
  if(target.hasAttribute('data-open-feedback')){
    closeMobileNav();
    document.getElementById('feedbackToggle')?.click();
    return;
  }
  if(target.hasAttribute('data-open-history')){
    closeMobileNav();
    document.getElementById('orderHistoryToggle')?.click();
    return;
  }
  if(target.dataset.mobileAuth){
    closeMobileNav();
    window.AntinAccount?.open(target.dataset.mobileAuth);
    return;
  }
  if(target.dataset.scrollTarget){
    scrollToSection(target.dataset.scrollTarget);
    return;
  }
  if(target.hasAttribute('data-reset-catalog')){
    if(target.tagName==='A') event.preventDefault();
    resetAllFilters({scrollTop:target.hasAttribute('data-scroll-top')});
    return;
  }
  if(target.dataset.footerCat){
    selectCategory(target.dataset.footerCat);
    return;
  }
  if(target.dataset.cat!==undefined){
    selectCategory(target.dataset.cat,{scroll:!document.getElementById('filterSidebar').classList.contains('is-open')});
    return;
  }
  if(target.dataset.adDot!==undefined){
    setAdSlide(Number(target.dataset.adDot)||0);
    startAdAutoplay();
    return;
  }
  if(target.dataset.adType){
    applyBannerAction(target.dataset.adType,target.dataset.adVal||'',target.dataset.adBrand||'');
    return;
  }
  if(target.dataset.warehouse!==undefined){
    activeWarehouse=target.dataset.warehouse;
    renderProducts();
    if(!document.getElementById('filterSidebar').classList.contains('is-open')) revealSearchResults();
    return;
  }
  if(target.dataset.brand!==undefined){
    const picked=target.dataset.brand;
    activeBrand=picked==='all'?'all':(resolveBrandName(picked)||picked);
    if(target.classList.contains('brand-rail-pill') && activeBrand!=='all'){
      activeCategory='Tất cả';
      activeGroup='all';
      activeDepartment='all';
      renderCategories();
    }
    if(target.hasAttribute('data-close-detail')) closeProductDetail();
    renderProducts();
    if(!document.getElementById('filterSidebar').classList.contains('is-open')) revealSearchResults();
    return;
  }
  if(target.dataset.openDetail){
    openProductDetail(target.dataset.openDetail);
    return;
  }
  if(target.dataset.wishlistKey){
    toggleSaved(target.dataset.wishlistKey);
    return;
  }
  if(target.tagName!=='BUTTON') return;

  const key=target.dataset.key, action=target.dataset.cartAction;
  if(action==='increase') setQuantity(key,(cart.get(key)?.quantity||0)+1);
  if(action==='decrease') setQuantity(key,(cart.get(key)?.quantity||0)-1);
  if(action==='remove') setQuantity(key,0);
  if(target.dataset.priceAction==='login') window.AntinAccount?.open('login');
  if(target.dataset.priceAction==='retry') void loadPrivatePrices();
  if(target.dataset.contact) contact(findProduct(key)?.name||'',target.dataset.contact);
});

document.addEventListener('change',event=>{
  const {key,cartAction}=event.target.dataset;
  if(cartAction==='quantity'){
    const value=event.target.value.trim();
    setQuantity(key,value===''?NaN:Number(value));
  }
  if(cartAction==='select' && cart.has(key)){
    if(orderSending) return;
    cart.get(key).selected=event.target.checked&&findProduct(key)?.availability!=='out_of_stock';
    resetOrderFeedback();
    saveCart(); renderCart(false);
  }
});

document.getElementById('cartToggle').addEventListener('click',openCart);
document.getElementById('viewCart').addEventListener('click',openCart);
document.getElementById('closeCart').addEventListener('click',closeCart);
document.getElementById('continueShopping').addEventListener('click',closeCart);
document.getElementById('cartDialog').addEventListener('close',()=>document.body.classList.remove('cart-open'));
document.getElementById('selectAll').addEventListener('change',event=>{
  if(orderSending) return;
  cart.forEach((item,key)=>item.selected=event.target.checked&&findProduct(key)?.availability!=='out_of_stock');
  resetOrderFeedback();
  saveCart(); renderCart(false);
});
document.getElementById('deleteCart').addEventListener('click',()=>{
  if(orderSending) return;
  cartRows(true).forEach(row=>cart.delete(row.key));
  resetOrderFeedback();
  saveCart(); renderCart();
  document.getElementById('cartFeedback').textContent='Đã xoá các sản phẩm được chọn khỏi giỏ hàng.';
});
document.getElementById('copyOrder').addEventListener('click',copyOrder);
document.getElementById('directOrderForm').addEventListener('submit',sendDirectOrder);
document.getElementById('newOrder').addEventListener('click',()=>{
  if(!orderSubmitted||orderSending)return;
  cartRows(true).forEach(row=>cart.delete(row.key));
  resetOrderFeedback();saveCart();renderCart();closeCart();
});
document.getElementById('editOrderAccount').addEventListener('click',()=>window.AntinAccount?.open('profile','shipping'));
document.getElementById('orderShippingSelect')?.addEventListener('change',()=>refreshOrderForm());

window.addEventListener('antin-account-changed',event=>{
  const nextId=event.detail?.id||null;
  const switched=nextId!==cartAccountId;
  if(switched){
    const guestItems=!cartAccountId&&nextId?new Map(cart):null;
    saveCart();
    CART_STORAGE_KEY=nextId?'antin-cart-account:'+nextId:'antin-cart-v1';
    cart=restoreCart();
    if(guestItems){
      for(const [key,item] of guestItems)cart.set(key,item);
      try{localStorage.removeItem('antin-cart-v1');}catch{}
    }
    cartAccountId=nextId;saveCart();
  }
  syncMobileNavAuth();
  resetOrderFeedback();
  if(PRIVATE_PRICES){
    if(nextId){
      const curAuth=window.AntinAccount?.headers?.().Authorization || ('cookie:'+nextId);
      const samePriceAuth=Boolean(curAuth) && (curAuth===privatePricesToken || (privatePricesToken==='cookie' && curAuth==='cookie:'+nextId)) && (priceState==='ready' || priceState==='loading');
      if(!samePriceAuth && (switched || (!privatePrices && priceState!=='loading'))) void loadPrivatePrices();
      else syncPriceSlots();
    }else{
      priceRequestSeq++;privatePrices=null;privatePricesToken='';priceState='locked';syncPriceSlots();
    }
  }else{
    renderCart();
  }
  syncQuantityControls();
});

document.getElementById('customerName').addEventListener('input',resetOrderFeedback);
document.getElementById('customerPhone').addEventListener('input',resetOrderFeedback);
document.getElementById('checkoutCart').addEventListener('click',()=>{
  if(!cartRows(true).length) return;
  if(!window.AntinAccount?.profile){window.AntinAccount?.open('login');return;}
  if(PRIVATE_PRICES && priceState!=='ready'){
    document.getElementById('cartFeedback').textContent=priceState==='error'
      ? 'Chưa tải được bảng giá. Đang thử tải lại, vui lòng bấm Liên hệ Zalo lại sau ít giây.'
      : 'Đang tải bảng giá, vui lòng đợi giây lát rồi bấm Liên hệ Zalo.';
    if(priceState==='error') void loadPrivatePrices();
    return;
  }
  if(!CONFIG.ZALO_URL){
    document.getElementById('cartFeedback').textContent='Kênh Zalo chưa được cấu hình.';
    return;
  }
  void copyOrder();
  window.open(CONFIG.ZALO_URL,'_blank','noopener,noreferrer');
});

loadProducts().then(()=>{
  cart=restoreCart();
  renderProducts(); renderCart();
  syncMobileNavAuth();
  void loadCatalogOverlay();
  // Kick off private price fetch in parallel with session restore when a stored token exists.
  if(PRIVATE_PRICES && window.AntinAccount?.hasToken?.() && !privatePrices && priceState!=='loading'){
    void loadPrivatePrices();
  }
  window.AntinAccount?.ready.then(()=>{
    syncMobileNavAuth();
    if(PRIVATE_PRICES && isSignedIn()){
      if(priceState==='ready' && privatePrices) syncPriceSlots();
      else if(priceState!=='loading') void loadPrivatePrices();
    }
  });
});

async function showPriceSyncStatus(){
  const element=document.getElementById('priceSyncStatus');
  if(!element)return;
  try{
    const response=await fetch('data/catalogue-status.json?t='+Date.now(),{cache:'no-store',signal:AbortSignal.timeout(10000)});
    if(!response.ok)throw new Error();
    const status=await response.json();
    const checked=Date.parse(status.checkedAt),source=Date.parse(status.sourceUpdatedAt);
    if(status.status!=='checked'||!Number.isFinite(checked)||!/^[a-f0-9]{64}$/.test(status.catalogueSha256))throw new Error();
    const script=[...document.scripts].find(item=>new URL(item.src||location.href).pathname.endsWith('/catalogue.js'));
    const version=script&&new URL(script.src).searchParams.get('v');
    if(version!==status.catalogueSha256.slice(0,12)){
      element.textContent='Có bảng giá mới. Tải lại trang để xem giá mới nhất.';return;
    }
    const format=value=>new Date(value).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh',hour:'2-digit',minute:'2-digit',day:'2-digit',month:'2-digit',year:'numeric'});
    element.textContent='Kiểm tra giá: '+format(checked)+(Number.isFinite(source)?' · Nguồn: '+format(source):' · Chưa xác định thời điểm nguồn');
    if(Date.now()-checked>36*3600000||status.freshness!=='fresh'||Date.now()-source>36*3600000)element.textContent+=' · Vui lòng xác nhận giá qua Zalo.';
  }catch{element.textContent='Chưa xác minh được thời điểm kiểm tra giá. Liên hệ Zalo để xác nhận.';}
}
function initFooterContacts(){
  const links=[
    ['topBarZalo',CONFIG.ZALO_URL],
    ['navZaloQuick',CONFIG.ZALO_URL],
    ['brandAdContact',CONFIG.ZALO_URL],
    ['footerZalo',CONFIG.ZALO_URL],
    ['footerSocialZalo',CONFIG.ZALO_URL],
    ['floatingZalo',CONFIG.ZALO_URL],
    ['mobileNavZalo',CONFIG.ZALO_URL],
    ['footerFacebook',CONFIG.FACEBOOK_URL],
    ['footerSocialFb',CONFIG.FACEBOOK_URL]
  ];
  for(const [id,url] of links){
    const el=document.getElementById(id);
    if(!el)continue;
    if(url)el.href=url;
    else el.hidden=true;
  }
}
window.AntinStore={
  getProducts:()=>visibleProducts(),
  productKey,
  findProduct,
  safeImageUrl,
  categoryKind,
  getPriceInfo(p){
    return {
      privatePrices:PRIVATE_PRICES,
      signedIn:isSignedIn(),
      state:priceState,
      text:resolvedPriceText(p),
    };
  },
  openProductDetail(keyOrProduct){
    const key=typeof keyOrProduct==='string'?keyOrProduct:productKey(keyOrProduct);
    openProductDetail(key);
  },
  retryPrices(){
    void loadPrivatePrices();
  },
  applyFilter(filter={}){
    const matchedCat=filter.category?resolveCategoryName(filter.category):'';
    activeCategory=matchedCat||'Tất cả';
    activeGroup=filter.group||'all';
    activeDepartment=filter.department||'all';
    activeBrand=filter.brand?(resolveBrandName(filter.brand)||filter.brand):'all';
    activeWarehouse=filter.warehouse||'all';
    inStockOnly=Boolean(filter.inStock);
    savedOnly=false;
    const input=document.getElementById('searchInput');
    if(input){
      input.value=filter.query?String(filter.query):'';
      const clearBtn=document.getElementById('searchClear');
      if(clearBtn) clearBtn.hidden=!input.value;
    }
    hideSearchSuggest();
    closeFilterMenu();
    closeMobileNav();
    renderCategories();
    renderProducts();
    revealSearchResults();
  },
};

initFooterContacts();
if(typeof requestIdleCallback==='function') requestIdleCallback(()=>void showPriceSyncStatus(),{timeout:2500});
else setTimeout(()=>void showPriceSyncStatus(),1200);
