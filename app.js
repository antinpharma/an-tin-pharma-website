const CONFIG = window.ANTIN_CONFIG || {};

const FALLBACK_PRODUCTS = (Array.isArray(window.ANTIN_PRODUCTS) && window.ANTIN_PRODUCTS.length)
  ? window.ANTIN_PRODUCTS.map(p => ({...p}))
  : [];

let products = [...FALLBACK_PRODUCTS];
let categories = ['Tất cả'];
let activeCategory = 'Tất cả';
let activeGroup = 'all';
let activeDepartment = 'all';
let openFilterToggle = null;
const GROUPS = window.ANTIN_GROUPS;
const DEPARTMENTS = window.ANTIN_DEPARTMENTS;
let CART_STORAGE_KEY = 'antin-cart-v1';
let cartAccountId=null;
const PRIVATE_PRICES = CONFIG.PRIVATE_PRICES === true;
let privatePrices = null;
let priceState = PRIVATE_PRICES ? 'locked' : 'ready';
let priceRequestSeq = 0;
const MAX_QUANTITY = 9999;
let cart = new Map();
let cartTouched = false;
let orderSending=false;
let orderSubmitted=false;
let memoryOrderAttempt=null;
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
function rebuildCategories(){
  const list=[...new Set(products.filter(p=>p.visible).map(p=>p.category).filter(Boolean))];
  categories=['Tất cả',...list];
  if(!categories.includes(activeCategory)) activeCategory='Tất cả';
}
function renderCategories(){
  document.getElementById('categories').innerHTML=categories.map(c=>`<button class="chip ${c===activeCategory?'active':''}" aria-pressed="${c===activeCategory}" data-cat="${esc(c)}">${esc(c)}</button>`).join('');
  document.querySelectorAll('.chip').forEach(b=>b.addEventListener('click',()=>{activeCategory=b.dataset.cat;renderCategories();renderProducts();}));
}
function productKey(p){
  return p.productId ? `id:${p.productId}` : `item:${JSON.stringify([p.name,p.spec,p.brand])}`;
}
function findProduct(key){
  return products.find(p=>p.visible && productKey(p)===key);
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
  return `<button type="button" class="price-locked" data-price-action="login"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg><span>${compact?'Đăng nhập xem giá':'Đăng nhập để xem giá'}</span></button>`;
}
function syncPriceSlots(){
  document.querySelectorAll('[data-price-key]').forEach(slot=>{
    const p=findProduct(slot.dataset.priceKey);
    if(p) slot.innerHTML=priceSlotMarkup(p,slot.dataset.priceCompact==='true');
  });
  renderCart();
}
async function loadPrivatePrices(){
  if(!PRIVATE_PRICES) return;
  const seq=++priceRequestSeq;
  if(!isSignedIn() || !CONFIG.ORDER_API_URL){
    privatePrices=null; priceState='locked'; syncPriceSlots(); return;
  }
  priceState='loading'; syncPriceSlots();
  const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),15000);
  try{
    const url=new URL('/prices',CONFIG.ORDER_API_URL).href;
    const response=await fetch(url,{
      method:'POST',headers:{'Content-Type':'application/json',...window.AntinAccount.headers()},
      body:'{}',credentials:'omit',redirect:'error',signal:controller.signal
    });
    const data=await response.json().catch(()=>null);
    if(seq!==priceRequestSeq) return;
    if(response.status===401){
      privatePrices=null; priceState='locked'; window.AntinAccount?.expire(); syncPriceSlots(); return;
    }
    if(!response.ok || data?.ok!==true || !data.prices || typeof data.prices!=='object') throw new Error();
    privatePrices=data.prices; priceState='ready'; syncPriceSlots();
  }catch{
    if(seq!==priceRequestSeq) return;
    privatePrices=null; priceState='error'; syncPriceSlots();
  }finally{clearTimeout(timeout);}
}
function unitPrice(p){
  // Only accept an unambiguous whole-dong catalogue price. Never guess a price.
  const value=resolvedPriceText(p);
  if(value===null) return null;
  if(!/^(?:\d+|\d{1,3}(?:\.\d{3})+)\s*(?:đ|₫|VND)$/i.test(value)) return null;
  const number=Number(value.replace(/\D/g,''));
  return Number.isSafeInteger(number) && number>0 && Number.isSafeInteger(number*MAX_QUANTITY) ? number : null;
}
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
function productImage(p,priority=false){
  const source=p.imageThumb||p.image;
  const variants=p.imageThumb&&p.imageRetina?` srcset="${esc(p.imageThumb)} 1x, ${esc(p.imageRetina)} 2x"`:'';
  const fallback=p.image&&source!==p.image?` data-full-src="${esc(p.image)}"`:'';
  return source ? `<img src="${esc(source)}"${variants}${fallback} alt="${esc(p.name)}" width="320" height="320" loading="${priority?'eager':'lazy'}" decoding="async"${priority?' fetchpriority="high"':''}>`
    : '<span class="image-placeholder">Ảnh sản phẩm</span>';
}
function quantityControl(p){
  const key=productKey(p), quantity=cart.get(key)?.quantity || 0;
  return `<div class="quantity-control" data-quantity-key="${esc(key)}">
    <button type="button" data-cart-action="decrease" data-key="${esc(key)}" aria-label="Giảm số lượng ${esc(p.name)}" ${quantity===0?'disabled':''}>−</button>
    <input type="number" min="0" max="${MAX_QUANTITY}" step="1" inputmode="numeric" value="${quantity}" data-cart-action="quantity" data-key="${esc(key)}" aria-label="Số lượng ${esc(p.name)}" ${p.availability==='out_of_stock'?'disabled':''}>
    <button type="button" data-cart-action="increase" data-key="${esc(key)}" aria-label="Tăng số lượng ${esc(p.name)}" ${quantity===MAX_QUANTITY||p.availability==='out_of_stock'?'disabled':''}>+</button>
  </div>`;
}
function syncQuantityControls(){
  document.querySelectorAll('[data-quantity-key]').forEach(control=>{
    const quantity=cart.get(control.dataset.quantityKey)?.quantity || 0;
    control.querySelector('input').value=quantity;
    control.querySelector('[data-cart-action="decrease"]').disabled=quantity===0;
    control.querySelector('[data-cart-action="increase"]').disabled=quantity===MAX_QUANTITY||findProduct(control.dataset.quantityKey)?.availability==='out_of_stock';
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
        <div class="cart-image">${productImage(row.product)}</div>
        <div class="cart-item-info"><h4>${esc(row.product.name)}</h4>
          <div class="cart-item-price">${priceSlotMarkup(row.product,true)}</div>
          ${row.product.availability==='out_of_stock'?'<span class="stock-badge">Hết hàng</span>':''}
          <div class="cart-item-bottom">${quantityControl(row.product)}<button class="remove-item" type="button" data-cart-action="remove" data-key="${esc(row.key)}" aria-label="Xoá ${esc(row.product.name)} khỏi giỏ hàng">Xoá</button></div>
          <small class="line-total">Thành tiền: <b>${pricesHidden?esc(priceSummaryFallback()):unitPrice(row.product)===null?'Liên hệ':money(unitPrice(row.product)*row.quantity)}</b></small>
        </div>
      </article>`).join('')}</section>`).join('')
    : '<div class="cart-empty"><span aria-hidden="true">＋</span><h3>Giỏ hàng đang trống</h3><p>Chọn sản phẩm bằng nút + để thêm vào giỏ hàng.</p></div>';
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
function renderGroups(){
  const button=(id,label)=>`<button type="button" class="group-button" data-group="${esc(id)}" aria-pressed="false"><span>${esc(label)}</span><span class="group-count" data-group-count="${esc(id)}">0</span></button>`;
  const markup=button('all','Tất cả sản phẩm')+GROUPS.sections.map(section=>{
    const children=section.children.filter(group=>products.some(p=>p.visible&&GROUPS.matches(p,group.id)));
    if(!children.length)return '';
    return `<details class="group-section" data-section="${section.id}" ${section.id==='medicines'?'open':''}><summary><span>${esc(section.label)}</span><span class="group-count" data-group-count="${section.id}"></span></summary><div>${button(section.id,'Tất cả '+section.label.toLocaleLowerCase('vi'))}${children.map(group=>button(group.id,group.label)).join('')}</div></details>`;
  }).join('')+button('unassigned','Chưa phân nhóm');
  document.querySelectorAll('[data-group-options]').forEach(element=>element.innerHTML=markup);
}
function renderDepartments(){
  const options=[{id:'all',label:'Tất cả khoa'},...DEPARTMENTS.definitions];
  const markup=options.map(department=>`<button type="button" class="group-button" data-department="${esc(department.id)}" aria-pressed="false"><span>${esc(department.label)}</span><span class="group-count" data-department-count="${esc(department.id)}">0</span></button>`).join('');
  document.querySelectorAll('[data-department-options]').forEach(element=>element.innerHTML=markup);
}
function refreshGroupFilters(candidates,resultCount){
  const {groupCounts,departmentCounts}=DEPARTMENTS.facetCounts(candidates,activeGroup,activeDepartment);
  document.querySelectorAll('[data-group-count]').forEach(el=>el.textContent=groupCounts[el.dataset.groupCount]||0);
  document.querySelectorAll('[data-group]').forEach(button=>{
    const selected=button.dataset.group===activeGroup;
    button.classList.toggle('active',selected);
    button.setAttribute('aria-pressed',String(selected));
    // Keep all groups reachable when another filter currently gives zero results.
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
  const query=document.getElementById('searchInput').value.trim();
  const labels=[query?`“${query}” — ${resultCount} sản phẩm`:'',activeDepartment!=='all'?`Khoa: ${DEPARTMENTS.labelFor(activeDepartment)}`:'',activeGroup!=='all'?GROUPS.labelFor(activeGroup):'',activeCategory!=='Tất cả'?activeCategory:''].filter(Boolean);
  document.getElementById('filterStatus').hidden=!labels.length;
  document.getElementById('filterDescription').textContent=labels.join(' · ');
  document.getElementById('mobileGroupLabel').textContent=activeGroup==='all'?'Tất cả nhóm':GROUPS.labelFor(activeGroup);
  document.getElementById('departmentToggle').classList.toggle('has-selection',activeDepartment!=='all');
  document.getElementById('departmentToggle').setAttribute('aria-label',activeDepartment==='all'?'Lọc theo khoa':`Lọc theo khoa, đang chọn ${DEPARTMENTS.labelFor(activeDepartment)}`);
  document.getElementById('groupToggle').classList.toggle('has-selection',activeGroup!=='all');
  document.getElementById('groupToggle').setAttribute('aria-label',activeGroup==='all'?'Nhóm sản phẩm':`Nhóm sản phẩm, đang chọn ${GROUPS.labelFor(activeGroup)}`);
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
  document.getElementById('customerName').value=account?.name||'';
  document.getElementById('customerPhone').value=account?.phone||'';
  document.getElementById('orderAccountNote').textContent=account?'Đơn sẽ được gửi bằng thông tin trong tài khoản của bạn.':'Vui lòng đăng nhập hoặc đăng ký tài khoản để gửi yêu cầu đặt hàng.';
  document.getElementById('editOrderAccount').hidden=!account;
  document.getElementById('orderAddress').hidden=!account;
  document.getElementById('orderAddress').textContent=account?[account.address,account.ward,account.province].join(', '):'';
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
  try{saved=JSON.parse(sessionStorage.getItem('antin-order-attempt-v1'))||saved;}catch{ /* In-memory retry protection remains available. */ }
  if(saved?.fingerprint!==fingerprint || !/^[a-f0-9-]{36}$/i.test(saved?.requestId||'')){
    const bytes=crypto.getRandomValues(new Uint8Array(16));bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
    const hex=[...bytes].map(n=>n.toString(16).padStart(2,'0')).join('');
    saved={fingerprint,requestId:[hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-')};
  }
  memoryOrderAttempt=saved;
  try{sessionStorage.setItem('antin-order-attempt-v1',JSON.stringify(saved));}catch{ /* Do not store customer data in the browser. */ }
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
  const customer={name:account.name,phone:account.phone,address:[account.address,account.ward,account.province].join(', ')};
  feedback.dataset.error='true';
  if(customer.name.length<2 || !/^(?:0|\+84)[0-9]{9}$/.test(customer.phone)){
    feedback.textContent='Vui lòng nhập tên và số điện thoại Việt Nam hợp lệ.';return;
  }
  if(rows.some(row=>!row.product.productId)){
    feedback.textContent='Một sản phẩm cần được kiểm tra mã. Vui lòng chọn Liên hệ Zalo để được hỗ trợ.';return;
  }
  const payload={customer,accountId:window.AntinAccount.profile.id,items:rows.map(row=>({productId:String(row.product.productId),quantity:row.quantity})).sort((a,b)=>a.productId.localeCompare(b.productId))};
  orderSending=true;refreshOrderForm();feedback.dataset.error='false';feedback.textContent='Đang gửi danh sách đến An Tín Pharma…';
  let requestId='';
  const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),180000);
  try{
    requestId=await orderAttempt(payload);
    const response=await fetch(CONFIG.ORDER_API_URL,{
      method:'POST',headers:{'Content-Type':'application/json',...window.AntinAccount.headers()},body:JSON.stringify({requestId,...payload}),signal:controller.signal,credentials:'omit',redirect:'error'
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
  }catch{ /* Keep a selectable preview when clipboard access is unavailable. */ }
  if(!copied){
    document.getElementById('orderPreview').open=true;
    const field=document.getElementById('orderMessage');
    field.focus(); field.select();
    try{ copied=document.execCommand('copy'); }catch{ /* Manual copy remains available. */ }
  }
  document.getElementById('cartFeedback').textContent=copied
    ? 'Đã sao chép danh sách. Hãy dán vào Zalo và gửi cho An Tín Pharma.'
    : 'Chưa sao chép được tự động. Hãy sao chép nội dung trong ô phía trên rồi dán vào Zalo.';
  return copied;
}
function renderProducts(){
  const q=document.getElementById('searchInput').value.trim();
  const needle=stripAccents(q).toLowerCase();
  const candidates=products.filter(p=>{
    if(!p.visible) return false;
    const inCat=activeCategory==='Tất cả'||p.category===activeCategory;
    if(!inCat)return false;
    let hay=productSearchTerms.get(p);
    if(hay===undefined){
      hay=stripAccents([p.name,p.brand,p.productId,p.active,p.spec,p.indication,p.category,GROUPS.groupFor(p).label].join(' ')).toLowerCase();
      productSearchTerms.set(p,hay);
    }
    return inCat&&(!needle||hay.includes(needle));
  });
  const filtered=candidates.filter(p=>GROUPS.matches(p,activeGroup)&&DEPARTMENTS.matches(p,activeDepartment));
  document.querySelector('.catalogue-results').classList.toggle('is-searching',Boolean(q));
  refreshGroupFilters(candidates,filtered.length);
  document.getElementById('count').textContent=`${filtered.length} sản phẩm`;
  const grid=document.getElementById('productGrid');
  matchingProducts=filtered;
  renderedProductCount=0;
  grid.innerHTML='';
  document.getElementById('loadMoreProducts').hidden=!filtered.length;
  document.getElementById('productProgress').textContent='';
  if(!filtered.length){grid.innerHTML='<div class="empty">Không tìm thấy sản phẩm phù hợp. Bạn có thể xóa bộ lọc hoặc thử từ khóa khác.</div>';return}
  appendProducts();
}
function appendProducts(){
  const batch=matchingProducts.slice(renderedProductCount,renderedProductCount+PRODUCT_BATCH_SIZE);
  if(!batch.length)return;
  const eagerCount=window.matchMedia('(max-width:640px)').matches?2:4;
  document.getElementById('productGrid').insertAdjacentHTML('beforeend',batch.map((p,index)=>`<article class="card ${cart.has(productKey(p))?'in-cart':''}">
    <div class="product-img">
      ${productImage(p,renderedProductCount+index<eagerCount)}
      ${p.availability==='out_of_stock'?'<span class="stock-badge">Hết hàng</span>':''}
    </div>
    <div class="card-body">
      <h3>${esc(p.name)}</h3>
      <div class="product-tags">
        ${p.category?`<span class="product-category-badge" data-category-kind="${categoryKind(p.category)}">${esc(p.category)}</span>`:''}
        <span class="product-group-label">${esc(GROUPS.groupFor(p).label)}</span>
      </div>
      ${p.brand?`<div class="meta"><b>Hãng:</b> ${esc(p.brand)}</div>`:''}
      <div class="price-slot" data-price-key="${esc(productKey(p))}">${priceSlotMarkup(p)}</div>
      <details class="product-details">
        <summary>Thông tin sản phẩm</summary>
        <div class="meta"><b>Phân loại:</b> ${esc(p.category||'Đang cập nhật')}</div>
        <div class="meta"><b>Hoạt chất:</b> ${esc(p.active||'Đang cập nhật')}</div>
        <div class="indication"><b>Chỉ định:</b> ${esc(p.indication||'Đang cập nhật')}</div>
      </details>
      <div class="product-quantity"><span>Số lượng</span>${quantityControl(p)}</div>
      <div class="actions">
        <button class="btn zalo" data-contact="Zalo" data-key="${esc(productKey(p))}">Zalo</button>
        <button class="btn fb" data-contact="Facebook" data-key="${esc(productKey(p))}">Facebook</button>
      </div>
    </div>
  </article>`).join(''));
  renderedProductCount+=batch.length;
  document.getElementById('loadMoreProducts').hidden=renderedProductCount>=matchingProducts.length;
  document.getElementById('productProgress').textContent=`Đang hiển thị ${renderedProductCount} / ${matchingProducts.length} sản phẩm`;
}
const loadMoreProducts=document.getElementById('loadMoreProducts');
loadMoreProducts.addEventListener('click',()=>{
  const firstNewIndex=renderedProductCount;
  appendProducts();
  if(loadMoreProducts.hidden){
    const card=document.querySelectorAll('#productGrid .card')[firstNewIndex];
    if(card){card.tabIndex=-1;card.focus({preventScroll:true});}
  }
});
if('IntersectionObserver' in window){
  new IntersectionObserver(entries=>{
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
    if((over.mode==='custom'||over.stockMode==='manual')&&over.availability) next.availability=over.availability;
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
      availability:over.availability||'in_stock',
    };
    if(over.group) item.group=over.group;
    if(Array.isArray(over.departments)&&over.departments.length) item.departments=over.departments;
    custom.push(item);
  }
  custom.sort((a,b)=>(overlayItems[b.productId]?.updatedAt||'').localeCompare(overlayItems[a.productId]?.updatedAt||''));
  return [...custom,...merged];
}
async function loadCatalogOverlay(){
  if(!CONFIG.ORDER_API_URL) return;
  try{
    const url=new URL('/catalog/overlay',CONFIG.ORDER_API_URL).href;
    const res=await fetch(url,{cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(8000)});
    if(!res.ok) return;
    const data=await res.json();
    if(data?.ok!==true || !data.items || typeof data.items!=='object' || !Object.keys(data.items).length) return;
    const base=Array.isArray(window.ANTIN_PRODUCTS)?window.ANTIN_PRODUCTS.map(p=>({...p})):[];
    products=applyCatalogOverlay(base,data.items);
    if(!cartTouched) cart=restoreCart();
    rebuildCategories(); renderCategories(); renderGroups(); renderDepartments();
    renderProducts(); renderCart();
  }catch{ /* Keep base catalogue.js intact when overlay is unreachable. */ }
}
async function loadProducts(){
  // Only read the catalogue mirrored by the authenticated sync workflow, then layer Seller Center updates.
  products=Array.isArray(window.ANTIN_PRODUCTS)?window.ANTIN_PRODUCTS.map(p=>({...p})):[];
  rebuildCategories(); renderCategories(); renderGroups(); renderDepartments();
}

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
  openFilterToggle=toggle;
  const panel=document.getElementById(toggle.getAttribute('aria-controls'));
  panel.hidden=false;
  panel.scrollTop=0;
  toggle.setAttribute('aria-expanded','true');
  updateHeaderHeight();
  document.getElementById('filterBackdrop').hidden=false;
  document.body.classList.add('filters-open');
}
document.querySelectorAll('.filter-toggle').forEach(toggle=>{
  toggle.addEventListener('click',()=>openFilterToggle===toggle?closeFilterMenu():openFilterMenu(toggle));
  toggle.addEventListener('keydown',event=>{
    if(event.key!=='ArrowDown')return;
    event.preventDefault();
    openFilterMenu(toggle);
    const panel=document.getElementById(toggle.getAttribute('aria-controls'));
    const selected=panel.querySelector('.group-button[aria-pressed="true"]');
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
document.addEventListener('click',event=>{
  if(openFilterToggle&&!event.target.closest('.filter-bar'))closeFilterMenu();
});
document.addEventListener('focusin',event=>{
  if(!openFilterToggle)return;
  const panel=document.getElementById(openFilterToggle.getAttribute('aria-controls'));
  if(!panel.contains(event.target)&&!event.target.closest('.filter-toggle'))closeFilterMenu();
});
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&openFilterToggle){event.preventDefault();closeFilterMenu(true);}
});
document.querySelectorAll('[data-group-options], [data-department-options]').forEach(element=>element.addEventListener('click',event=>{
  const button=event.target.closest('[data-group], [data-department]');
  if(!button)return;
  if(button.dataset.group!==undefined)activeGroup=button.dataset.group;
  if(button.dataset.department!==undefined)activeDepartment=button.dataset.department;
  closeFilterMenu();
  renderProducts();
  document.querySelector('.catalogue-results').focus({preventScroll:true});
  revealSearchResults();
}));
document.getElementById('clearFilters').addEventListener('click',()=>{
  activeGroup='all';activeDepartment='all';activeCategory='Tất cả';
  document.getElementById('searchInput').value='';
  renderCategories();renderProducts();
  document.getElementById('searchInput').focus({preventScroll:true});
  revealSearchResults();
});
const searchHeader=document.querySelector('.header');
function updateHeaderHeight(){
  const height=searchHeader.getBoundingClientRect().height;
  document.documentElement.style.setProperty('--header-height',`${height}px`);
  return height;
}
new ResizeObserver(updateHeaderHeight).observe(searchHeader);
function revealSearchResults(){
  const headerHeight=updateHeaderHeight();
  const results=document.querySelector('.catalogue-results');
  window.scrollTo({top:Math.max(0,results.getBoundingClientRect().top+window.scrollY-headerHeight-12),behavior:'instant'});
}
document.getElementById('searchInput').addEventListener('input',event=>{
  if(event.isComposing)return;
  renderProducts();
  revealSearchResults();
});
document.getElementById('searchInput').addEventListener('compositionend',()=>{
  renderProducts();
  revealSearchResults();
});
document.getElementById('searchForm').addEventListener('submit',event=>{
  event.preventDefault();
  renderProducts();
  document.getElementById('searchInput').blur();
  revealSearchResults();
});
document.getElementById('year').textContent=new Date().getFullYear();
document.addEventListener('error',event=>{
  if(event.target.matches?.('.product-img img, .cart-image img')){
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
document.addEventListener('click',event=>{
  const button=event.target.closest('button');
  if(!button) return;
  const key=button.dataset.key, action=button.dataset.cartAction;
  if(action==='increase') setQuantity(key,(cart.get(key)?.quantity||0)+1);
  if(action==='decrease') setQuantity(key,(cart.get(key)?.quantity||0)-1);
  if(action==='remove') setQuantity(key,0);
  if(button.dataset.priceAction==='login') window.AntinAccount?.open('login');
  if(button.dataset.priceAction==='retry') void loadPrivatePrices();
  if(button.dataset.contact) contact(findProduct(key)?.name||'',button.dataset.contact);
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
document.getElementById('editOrderAccount').addEventListener('click',()=>window.AntinAccount?.open('profile'));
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
  resetOrderFeedback();
  if(PRIVATE_PRICES){
    if(nextId){
      if(switched || (!privatePrices && priceState!=='loading')) void loadPrivatePrices();
      else syncPriceSlots();
    }else{
      priceRequestSeq++;privatePrices=null;priceState='locked';syncPriceSlots();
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
  // Open during the click gesture so browsers do not block the new tab after an await.
  void copyOrder();
  window.open(CONFIG.ZALO_URL,'_blank','noopener,noreferrer');
});
loadProducts().then(()=>{
  cart=restoreCart();
  renderProducts(); renderCart();
  void loadCatalogOverlay();
  window.AntinAccount?.ready.then(()=>{
    if(PRIVATE_PRICES && isSignedIn() && !privatePrices && priceState!=='loading') void loadPrivatePrices();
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
  const links=[['footerZalo',CONFIG.ZALO_URL],['footerFacebook',CONFIG.FACEBOOK_URL]];
  for(const [id,url] of links){
    const el=document.getElementById(id);
    if(!el)continue;
    if(url)el.href=url;
    else el.hidden=true;
  }
}
initFooterContacts();
void showPriceSyncStatus();
