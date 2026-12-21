import { readFile, writeFile, appendFile, access, mkdir } from 'node:fs/promises';
import { resolve, relative, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext, Script } from 'node:vm';
import { createHash } from 'node:crypto';
import { syncImages } from './sync-images.mjs';
import {buildAudit, readSheetsJson, delay} from './price-audit.mjs';

export function readWindow(source, key) {
  const context = { window: {} };
  runInNewContext(source, context, { timeout: 1000 });
  return JSON.parse(JSON.stringify(context.window[key]));
}

export function updatePrices(products, values, multiplier=1000, fallbacks={}) {
  if(![1,1000].includes(multiplier))throw new Error('Expected an explicit price multiplier of 1 or 1000.');
  if (!fallbacks || typeof fallbacks !== 'object' || Array.isArray(fallbacks)
    || Object.entries(fallbacks).some(([id,price]) => !/^\d+$/.test(id) || !Number.isSafeInteger(price) || price <= 0)) {
    throw new Error('Expected explicitly confirmed fallback prices in whole VND by Product ID.');
  }
  if (!Array.isArray(products) || !products.length) throw new Error('Catalogue is empty.');
  const ids = products.map(p => String(p.productId ?? '').trim());
  if (ids.some(id => !id) || new Set(ids).size !== ids.length) {
    throw new Error('Catalogue must contain unique, nonempty Product IDs.');
  }
  const headers = values?.[1];
  const required = ['product_id', 'sales_region_code', 'retail_price_value'];
  if (!Array.isArray(headers) || required.some(h => headers.filter(v => v === h).length !== 1)) {
    throw new Error('Expected unique price headers in row 2. Catalogue was not changed.');
  }
  const [idCol, regionCol, priceCol] = required.map(h => headers.indexOf(h));
  const byId = new Map();
  for (const row of values.slice(2)) {
    if (row[regionCol] !== 'MIENNAM') continue;
    const id = String(row[idCol] ?? '').trim();
    if (!id) continue;
    const value = row[priceCol];
    // Only accept actual numbers from UNFORMATTED_VALUE, never infer separators.
    const price = typeof value === 'number' && Number.isFinite(value) && value > 0
      && Number.isSafeInteger(Math.round(value * multiplier)) && Math.round(value * multiplier) > 0
      ? Math.round(value * multiplier) : null;
    if (!byId.has(id)) byId.set(id, new Set());
    byId.get(id).add(price);
  }
  if (!byId.size) throw new Error('No MIENNAM data found. Catalogue was not changed.');
  const changes = [];
  const uncertain = [];
  const updated = products.map((product, index) => {
    const candidates = byId.get(ids[index]);
    // A confirmed fallback only covers an absent southern row. Invalid or
    // conflicting source prices still require contact; never borrow northern prices.
    const number = candidates ? (candidates.size === 1 ? [...candidates][0] : null)
      : (Object.hasOwn(fallbacks, ids[index]) ? fallbacks[ids[index]] : null);
    const price = number == null ? 'Liên hệ' : number.toLocaleString('vi-VN') + 'đ';
    if (number == null) uncertain.push(ids[index]);
    if (price !== product.price) changes.push({ productId: ids[index], before: product.price, after: price });
    return { ...product, price };
  });
  return { products: updated, changes, uncertain };
}

export function updateCatalogue(products,values,multiplier,fallbacks={}){
  // Data san owns A:G only. Its manually maintained H:J can drift after refresh.
  const headers=values?.[1]?.slice(0,7);
  const required=['product_id','sales_region_code','product_name','brand','product_category','retail_price_value'];
  if(!Array.isArray(headers)||required.some(name=>headers.filter(h=>h===name).length!==1))throw new Error('Expected unique catalogue headers in row 2. Catalogue was not changed.');
  const columns=Object.fromEntries(headers.map((header,index)=>[header,index]));
  const text=value=>typeof value==='string'?value.trim():'';
  const byId=new Map();
  for(const row of values.slice(2)){
    if(row[columns.sales_region_code]!=='MIENNAM')continue;
    const productId=String(row[columns.product_id]??'').trim();
    if(!productId)throw new Error('A MIENNAM product is missing its Product ID. Catalogue was not changed.');
    const details={name:text(row[columns.product_name]),brand:text(row[columns.brand]),category:text(row[columns.product_category])};
    if(byId.has(productId)&&JSON.stringify(byId.get(productId))!==JSON.stringify(details))throw new Error(`Product ${productId} has conflicting source details. Catalogue was not changed.`);
    byId.set(productId,details);
  }
  if(!byId.size)throw new Error('No MIENNAM products found. Catalogue was not changed.');
  const original=new Map(products.map(p=>[String(p.productId),p]));
  if(original.size!==products.length)throw new Error('Duplicate catalogue IDs.');
  const merged=products.map(product=>{
    const source=byId.get(String(product.productId));
    if(!source)return {...product}; // Never delete an existing product automatically.
    const updated={...product};
    for(const [field,value] of Object.entries(source))if(value)updated[field]=value;
    return updated; // Image, visibility and existing missing-source details stay intact.
  });
  let added=0;
  for(const [productId,source] of byId){
    if(original.has(productId))continue;
    merged.push({productId,...source,name:source.name||'Đang cập nhật',category:source.category||'Khác',active:'',indication:'',spec:'',price:'Liên hệ',image:'',visible:true});added++;
  }
  const priced=updatePrices(merged,values,multiplier,fallbacks);
  priced.products=updateAvailability(priced.products,values);
  const changes=priced.products.filter(p=>JSON.stringify(original.get(p.productId))!==JSON.stringify(p)).map(p=>({productId:p.productId}));
  return {...priced,changes,added};
}

export function mergeManualDataSanRows(dataSanValues, manualValues) {
  if (!Array.isArray(manualValues) || manualValues.length < 2) {
    return { values: dataSanValues, manualExtras: new Map() };
  }
  const headers = manualValues[0].map(h => String(h ?? '').normalize('NFC').trim().toLowerCase());
  const col = name => headers.indexOf(name);
  const idCol = col('product_id'), regionCol = col('sales_region_code'), nameCol = col('product_name');
  const brandCol = col('brand'), catCol = col('product_category'), priceCol = col('retail_price_value');
  const activeCol = col('hoạt chất'), indCol = col('chỉ định'), imgCol = col('link ảnh url'), specCol = col('quy cách');
  if (idCol < 0 || regionCol < 0 || nameCol < 0) {
    return { values: dataSanValues, manualExtras: new Map() };
  }
  const dsHeaders = dataSanValues?.[1] || [];
  const dsIdCol = dsHeaders.indexOf('product_id'), dsRegionCol = dsHeaders.indexOf('sales_region_code');
  const merged = dataSanValues.map(r => Array.isArray(r) ? [...r] : r);
  const existingDsIds = new Set();
  if (dsIdCol >= 0 && dsRegionCol >= 0) {
    for (let i = 2; i < merged.length; i++) {
      if (merged[i]?.[dsRegionCol] === 'MIENNAM') {
        const id = String(merged[i]?.[dsIdCol] ?? '').trim();
        if (id) existingDsIds.add(id);
      }
    }
  }
  const manualExtras = new Map();
  for (const row of manualValues.slice(1)) {
    if (String(row[regionCol] ?? '').trim() !== 'MIENNAM') continue;
    const id = String(row[idCol] ?? '').trim();
    if (!id) continue;
    const str = idx => idx >= 0 && typeof row[idx] === 'string' ? row[idx].trim() : '';
    const rawPrice = priceCol >= 0 ? row[priceCol] : '';
    const numPrice = typeof rawPrice === 'number' && Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : '';
    const name = str(nameCol), brand = str(brandCol), cat = str(catCol);
    // Keep Drive Daily prices and Kho Bình Dương (BD) stock strictly intact for existing check rows!
    // Only append brand-new manual products (with BD stock = 0 so 2-warehouse rule computes from MISA + BD).
    if (!existingDsIds.has(id)) {
      merged.push([id, 'MIENNAM', name, brand, cat || 'Khác', numPrice, 0]);
      existingDsIds.add(id);
    }
    manualExtras.set(id, {
      spec: str(specCol),
      active: str(activeCol),
      indication: str(indCol),
      imageUrl: str(imgCol),
    });
  }
  return { values: merged, manualExtras };
}

export function readBdStocks(values, checkValues = null) {
  const headers = values?.[1] || [];
  const idCol = headers.indexOf('product_id'), regionCol = headers.indexOf('sales_region_code');
  if (idCol < 0 || regionCol < 0) throw new Error('Missing stock matching headers.');
  const rawById = new Map();
  if (headers[6] === 'Tồn khả dụng') {
    for (const row of values.slice(2)) {
      if (row[regionCol] !== 'MIENNAM') continue;
      const id = String(row[idCol] ?? '').trim(), raw = row[6];
      const valid = typeof raw === 'number' && Number.isFinite(raw) && raw >= 0;
      if (!rawById.has(id)) rawById.set(id, new Set());
      rawById.get(id).add(valid ? Math.round(raw) : null);
    }
  }
  let presentInCheck = null;
  if (Array.isArray(checkValues)) {
    const chHeaders = checkValues?.[1]?.slice(0, 6) || [];
    const chIdCol = chHeaders.indexOf('product_id'), chRegionCol = chHeaders.indexOf('sales_region_code');
    if (chIdCol >= 0 && chRegionCol >= 0) {
      presentInCheck = new Set();
      for (const row of checkValues.slice(2)) {
        if (row[chRegionCol] !== 'MIENNAM') continue;
        const id = String(row[chIdCol] ?? '').trim();
        if (id) presentInCheck.add(id);
      }
    }
  }
  const stocks = new Map();
  for (const [id, candidates] of rawById) {
    const val = candidates.size === 1 ? [...candidates][0] : null;
    if (presentInCheck && !presentInCheck.has(id)) stocks.set(id, 0);
    else if (val !== null) stocks.set(id, val);
  }
  return { stocks, presentInCheck };
}

export function readMisaStocks(values) {
  const headers = values?.[0]?.map(h => String(h ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').trim().toLowerCase());
  if (!Array.isArray(headers)) throw new Error('Expected MISA stock headers in row 1. Catalogue was not changed.');
  const codeCol = headers.findIndex(h => /^ma hang$/.test(h));
  const stockCol = headers.findIndex(h => /^sl ton/.test(h));
  if (codeCol < 0 || stockCol < 0) {
    throw new Error('Expected Mã hàng and SL tồn headers in MISA TongHop_SKU row 1. Catalogue was not changed.');
  }
  const stocks = new Map();
  for (const row of values.slice(1)) {
    const id = String(row[codeCol] ?? '').trim();
    if (!id) continue;
    const raw = row[stockCol];
    let qty = 0;
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      qty = Math.max(0, Math.round(raw));
    } else if (typeof raw === 'string' && raw.trim()) {
      const txt = raw.trim();
      if (/^#(?:REF!|N\/A|VALUE!|ERROR!|DIV\/0!|NAME\?|NUM!|SPILL!)/.test(txt)) {
        throw new Error(`Sheet error in MISA stock for product ${id}. Catalogue was not changed.`);
      }
      const cleaned = txt.replace(/\./g, '').replace(',', '.');
      const parsed = Number(cleaned);
      qty = Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : 0;
    }
    stocks.set(id, qty);
  }
  if (!stocks.size) throw new Error('No MISA stock rows found. Catalogue was not changed.');
  return stocks;
}

export function applyCombinedStockRule(products, dataSanValues, checkValues, misaValues, minTotalStock = 10) {
  const threshold = Number.isInteger(minTotalStock) && minTotalStock > 0 ? minTotalStock : 10;
  const { stocks: bdMap } = readBdStocks(dataSanValues, checkValues);
  const misaMap = readMisaStocks(misaValues);
  const bdStocks = {};
  const updated = products.map(product => {
    const id = String(product.productId);
    const bd = bdMap.has(id) ? bdMap.get(id) : 0;
    const misa = misaMap.has(id) ? misaMap.get(id) : 0;
    bdStocks[id] = bd;
    // Actual Da Nang warehouse stock = MISA book total minus BD (Thuocsi Miền Nam) stock.
    const daNang = Math.max(0, misa - bd);
    const total = daNang + bd;
    const available = total >= threshold;
    return {
      ...product,
      availability: available ? 'in_stock' : 'out_of_stock',
      warehouses: {
        dn: available && daNang > 0 ? 'in_stock' : 'out_of_stock',
        bd: available && bd > 0 ? 'in_stock' : 'out_of_stock',
      },
    };
  });
  return { products: updated, bdStocks };
}

export function updateAvailability(products,values){
  const headers=values?.[1]||[];
  const idCol=headers.indexOf('product_id'),regionCol=headers.indexOf('sales_region_code');
  const stocks=new Map();
  if(idCol<0||regionCol<0)throw new Error('Missing stock matching headers.');
  // Publish a status only, never the source quantity or internal inventory notes.
  if(headers[6]==='Tồn khả dụng')for(const row of values.slice(2)){
    if(row[regionCol]!=='MIENNAM')continue;
    const id=String(row[idCol]??'').trim(),raw=row[6];
    const valid=typeof raw==='number'&&Number.isFinite(raw)&&raw>=0;
    if(!stocks.has(id))stocks.set(id,new Set());
    stocks.get(id).add(valid?raw:null);
  }
  return products.map(product=>{
    const candidates=stocks.get(String(product.productId));
    const value=candidates?.size===1?[...candidates][0]:null;
    return {...product,availability:value==null?'unknown':value===0?'out_of_stock':'in_stock'};
  });
}

export function applyAvailabilityCheck(products, values) {
  const headers = values?.[1]?.slice(0, 6);
  const required = ['product_id', 'sales_region_code', 'product_category'];
  if (!Array.isArray(headers) || required.some(h => headers.filter(v => v === h).length !== 1)) {
    throw new Error('Expected unique Product ID, region and category headers in Check row 2. Catalogue was not changed.');
  }
  const [idCol, regionCol, categoryCol] = required.map(h => headers.indexOf(h));
  const present = new Set();
  const categories = new Map();
  for (const row of values.slice(2)) {
    if (row[regionCol] !== 'MIENNAM') continue;
    const id = String(row[idCol] ?? '').trim();
    if (!/^\d+$/.test(id)) throw new Error('Invalid MIENNAM Product ID in Check. Catalogue was not changed.');
    present.add(id);
    const rawCategory = row[categoryCol];
    if (rawCategory != null && typeof rawCategory !== 'string') {
      throw new Error(`Invalid Check product_category for product ${id}. Catalogue was not changed.`);
    }
    const category = rawCategory?.trim() || '';
    if (/^#(?:REF!|N\/A|VALUE!|ERROR!|DIV\/0!|NAME\?|NUM!|SPILL!)/.test(category)) {
      throw new Error(`Sheet error in Check product_category for product ${id}. Catalogue was not changed.`);
    }
    if (category) {
      if (categories.has(id) && categories.get(id) !== category) {
        throw new Error(`Conflicting Check product_category for product ${id}. Catalogue was not changed.`);
      }
      categories.set(id, category);
    }
  }
  if (!present.size) throw new Error('No MIENNAM products found in Check. Catalogue was not changed.');
  // Presence alone does not prove stock: retain Data san's zero/unknown status.
  // Sync column F product_category for present southern rows; keep existing category when absent or blank.
  return products.map(product => {
    const id = String(product.productId);
    const updated = present.has(id) ? {...product} : {...product, availability: 'out_of_stock'};
    const category = categories.get(id);
    if (category) updated.category = category;
    return updated;
  });
}

export function readProductDetails(values) {
  // Backup Sheet1 has its header in row 1, unlike Data san's row 2.
  const headers = values?.[0]?.map(h => String(h).normalize('NFC').trim().toLowerCase());
  const required = ['product_id','sales_region_code','hoạt chất','chỉ định','link ảnh url'];
  if (!Array.isArray(headers) || required.some(h => headers.filter(v => v === h).length !== 1)) {
    throw new Error('Expected unique product detail headers in backup row 1. Catalogue was not changed.');
  }
  const [idCol, regionCol, activeCol, indicationCol, imageCol] = required.map(h => headers.indexOf(h));
  const byId = new Map();
  for (const row of values.slice(1)) {
    if (row[regionCol] !== 'MIENNAM') continue;
    const id = String(row[idCol] ?? '').trim();
    if (!id) throw new Error('A backup MIENNAM product is missing its Product ID.');
    const detail = {};
    for (const [field,col] of [['active',activeCol],['indication',indicationCol],['imageUrl',imageCol]]) {
      const value = row[col];
      if (value != null && typeof value !== 'string') throw new Error(`Invalid backup ${field} for product ${id}.`);
      detail[field] = value?.trim() || '';
      if (/^#(?:REF!|N\/A|VALUE!|ERROR!|DIV\/0!|NAME\?|NUM!|SPILL!)/.test(detail[field])) throw new Error(`Sheet error in backup ${field} for product ${id}.`);
    }
    if (byId.has(id) && JSON.stringify(byId.get(id)) !== JSON.stringify(detail)) throw new Error(`Conflicting backup details for product ${id}.`);
    byId.set(id, detail);
  }
  if (!byId.size) throw new Error('No MIENNAM product details found in backup.');
  return byId;
}

export function updateProductDetails(products, byId) {
  return products.map(product => {
    const details = byId.get(String(product.productId));
    const updated = {...product};
    for (const field of ['active','indication']) if (details?.[field]) updated[field] = details[field];
    return updated;
  });
}

export function validatePriceScale(before, after) {
  // Detect a feed-wide unit change; never guess a new multiplier automatically.
  const parse = value => typeof value === 'string' && /^\d{1,3}(?:\.\d{3})*đ$/.test(value)
    ? Number(value.replace(/[.đ]/g,'')) : null;
  const previous = new Map(before.map(p => [String(p.productId),parse(p.price)]));
  let compared = 0, unitShift = 0;
  for (const p of after) {
    const oldPrice = previous.get(String(p.productId)), newPrice = parse(p.price);
    if (!oldPrice || !newPrice) continue;
    compared++;
    const ratio = newPrice / oldPrice;
    if ((ratio >= 0.0008 && ratio <= 0.0012) || (ratio >= 800 && ratio <= 1200)) unitShift++;
  }
  if (compared >= 10 && unitShift / compared >= 0.8) {
    throw new Error('Possible 1000x price unit change. Confirm PRICE_MULTIPLIER against Data san before publishing. Catalogue was not changed.');
  }
}

async function fetchSheetValues(sheetUrl, sheetName, columns, token, fetchImpl, valueRenderOption = 'UNFORMATTED_VALUE') {
  if (!token) throw new Error('Missing GOOGLE_ACCESS_TOKEN.');
  const source = new URL(sheetUrl);
  const id = source.hostname === 'docs.google.com'
    && source.pathname.match(/^\/spreadsheets\/d\/([\w-]+)(?:\/|$)/)?.[1];
  if (!id || !sheetName) throw new Error('Invalid Sheet source configuration.');
  const range = "'" + sheetName.replaceAll("'", "''") + "'!A1:" + columns;
  const url = new URL(`https://sheets.googleapis.com/v4/spreadsheets/${id}/values/${encodeURIComponent(range)}`);
  url.searchParams.set('valueRenderOption', valueRenderOption);
  const data = await readSheetsJson(url, token, fetchImpl);
  if (!Array.isArray(data.values)) throw new Error('Empty Sheets response. Catalogue was not changed.');
  return data.values;
}

export async function fetchPriceValues(config, token, fetchImpl = fetch) {
  if (config.PRICE_REGION !== 'MIENNAM' || ![1,1000].includes(config.PRICE_MULTIPLIER)) throw new Error('Expected MIENNAM and an explicit price multiplier.');
  return fetchSheetValues(config.PRICE_SOURCE_SHEET_URL, config.PRICE_SHEET_NAME, 'G', token, fetchImpl);
}

export async function fetchDetailValues(config, token, fetchImpl = fetch) {
  return fetchSheetValues(config.DETAIL_SOURCE_SHEET_URL, config.DETAIL_SHEET_NAME, 'J', token, fetchImpl);
}

export async function fetchAvailabilityCheckValues(config, token, fetchImpl = fetch) {
  return fetchSheetValues(config.AVAILABILITY_CHECK_SHEET_URL, config.AVAILABILITY_CHECK_SHEET_NAME, 'F', token, fetchImpl);
}

export async function fetchMisaStockValues(config, token, fetchImpl = fetch) {
  return fetchSheetValues(config.MISA_STOCK_SHEET_URL, config.MISA_STOCK_SHEET_NAME || 'TongHop_SKU', 'D', token, fetchImpl);
}

export async function fetchMisaSnapshotValues(config, token, fetchImpl = fetch) {
  const summaryRows = await fetchSheetValues(config.MISA_STOCK_SHEET_URL, config.MISA_STOCK_SHEET_NAME || 'TongHop_SKU', 'T', token, fetchImpl, 'FORMATTED_VALUE');
  let detailRows = [];
  if (config.MISA_DETAIL_SHEET_NAME) {
    try {
      detailRows = await fetchSheetValues(config.MISA_STOCK_SHEET_URL, config.MISA_DETAIL_SHEET_NAME, 'L', token, fetchImpl, 'FORMATTED_VALUE');
    } catch {
      detailRows = [];
    }
  }
  return { summaryRows, detailRows };
}

export async function fetchManualSheetValues(config, token, fetchImpl = fetch) {
  if (!config.MANUAL_SHEET_NAME) return null;
  try {
    return await fetchSheetValues(config.PRICE_SOURCE_SHEET_URL, config.MANUAL_SHEET_NAME, 'N', token, fetchImpl);
  } catch (err) {
    if (/HTTP 400|Empty Sheets response/i.test(String(err?.message || ''))) return null;
    throw err;
  }
}

export function renderUpdate(source, html, result) {
  if (!result.changes.length) return { catalogue: source, html };
  const catalogue = 'window.ANTIN_PRODUCTS = ' + JSON.stringify(result.products) + ';\n';
  new Script(catalogue);
  const version = createHash('sha256').update(catalogue).digest('hex').slice(0, 12);
  const pattern = /(<script\s+src=")catalogue\.js(?:\?[^"\s]*)?("(?:\s+defer)?\s*>)/g;
  if ([...html.matchAll(pattern)].length !== 1) throw new Error('Expected one catalogue script in index.html.');
  const preloadPattern = /(<link\s+rel="preload"\s+href=")catalogue\.js(?:\?[^"\s]*)?("[^>]*>)/g;
  const updatedHtml = html
    .replace(pattern, `$1catalogue.js?v=${version}$2`)
    .replace(preloadPattern, `$1catalogue.js?v=${version}$2`);
  return { catalogue, html: updatedHtml };
}

export async function validateAssets(root, html, products) {
  const references = [...html.matchAll(/(?:src|href)="([^"#]+)"/g)].map(m => m[1]);
  references.push(...products.flatMap(p => [p.image,p.imageThumb,p.imageRetina]).filter(Boolean));
  for (const ref of references) {
    if (/^(?:https?:)?\/\//.test(ref)) continue;
    const file = resolve(root, ref.split(/[?#]/)[0]);
    const rel = relative(root, file);
    if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('Asset outside website directory.');
    await access(file);
  }
}

export function stripPublicPrices(products) {
  return products.map(({ price: _omitted, ...rest }) => rest);
}

export async function pushPrivatePrices(prices, { url, syncKey, bdStocks = null, fetchImpl = fetch, sleep = delay } = {}) {
  if (!syncKey || typeof syncKey !== 'string') throw new Error('Missing PRICE_SYNC_KEY. Private prices were not updated.');
  if (!url) throw new Error('Missing private price endpoint URL.');
  const expectedCount = Object.keys(prices || {}).length;
  if (!expectedCount) throw new Error('Price map is empty.');
  const payloadObj = { prices };
  if (bdStocks && typeof bdStocks === 'object' && Object.keys(bdStocks).length) {
    payloadObj.bdStocks = bdStocks;
  }
  const payload = JSON.stringify(payloadObj);
  for (let attempt = 0; attempt < 3; attempt++) {
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${syncKey}` },
        body: payload,
        redirect: 'manual',
        signal: AbortSignal.timeout(20000)
      });
    } catch {
      if (attempt === 2) throw new Error('Private price upload failed after 3 network attempts. Catalogue was not changed.');
      await sleep(1000 * 2 ** attempt);
      continue;
    }
    if (!response.ok) {
      if ([429, 500, 502, 503, 504].includes(response.status) && attempt < 2) {
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      throw new Error(`Private price upload rejected (HTTP ${response.status}). Catalogue was not changed.`);
    }
    let data;
    try { data = await response.json(); }
    catch { throw new Error('Private price endpoint returned invalid JSON. Catalogue was not changed.'); }
    if (data?.ok !== true || data.count !== expectedCount || !/^[a-f0-9]{64}$/.test(data.pricesSha256 || '')) {
      throw new Error('Private price endpoint returned an incomplete receipt. Catalogue was not changed.');
    }
    return data;
  }
}

export async function pushAuthenticatedMisa(snapshot, { url, syncKey, fetchImpl = fetch, sleep = delay } = {}) {
  if (!syncKey || typeof syncKey !== 'string') throw new Error('Missing PRICE_SYNC_KEY. MISA snapshot was not updated.');
  if (!url) throw new Error('Missing MISA sync endpoint URL.');
  if (!Array.isArray(snapshot?.summaryRows) || snapshot.summaryRows.length < 2) {
    throw new Error('MISA snapshot is empty.');
  }
  const payload = JSON.stringify({
    summaryRows: snapshot.summaryRows,
    detailRows: Array.isArray(snapshot.detailRows) ? snapshot.detailRows : [],
  });
  for (let attempt = 0; attempt < 3; attempt++) {
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${syncKey}` },
        body: payload,
        redirect: 'manual',
        signal: AbortSignal.timeout(25000),
      });
    } catch {
      if (attempt === 2) throw new Error('Authenticated MISA upload failed after 3 network attempts.');
      await sleep(1000 * 2 ** attempt);
      continue;
    }
    if (!response.ok) {
      if ([429, 500, 502, 503, 504].includes(response.status) && attempt < 2) {
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      throw new Error(`Authenticated MISA upload rejected (HTTP ${response.status}).`);
    }
    let data;
    try { data = await response.json(); }
    catch { throw new Error('Authenticated MISA endpoint returned invalid JSON.'); }
    if (data?.ok !== true || !Number.isInteger(data.total) || data.total < 1) {
      throw new Error('Authenticated MISA endpoint returned an incomplete receipt.');
    }
    return data;
  }
}

export async function syncPrices({ root = process.cwd(), token = process.env.GOOGLE_ACCESS_TOKEN, priceSyncKey = process.env.PRICE_SYNC_KEY, fetchImpl = fetch } = {}) {
  const read = name => readFile(resolve(root, name), 'utf8');
  const [source, html, configSource, app] = await Promise.all(['catalogue.js', 'index.html', 'config.js', 'app.js'].map(read));
  for (const text of [source, configSource, app]) new Script(text);
  const publicConfig = readWindow(configSource, 'ANTIN_CONFIG');
  let internalSyncConfig = {};
  try {
    internalSyncConfig = JSON.parse(await read('scripts/sync-config.json'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const config = { ...internalSyncConfig, ...publicConfig };
  const products = readWindow(source, 'ANTIN_PRODUCTS');
  const [rawValues, detailValues, checkValues, misaValues, manualValues] = await Promise.all([
    fetchPriceValues(config, token, fetchImpl), fetchDetailValues(config, token, fetchImpl),
    fetchAvailabilityCheckValues(config, token, fetchImpl),
    config.MISA_STOCK_SHEET_URL ? fetchMisaStockValues(config, token, fetchImpl) : Promise.resolve(null),
    config.MANUAL_SHEET_NAME ? fetchManualSheetValues(config, token, fetchImpl) : Promise.resolve(null),
  ]);
  const { values, manualExtras } = mergeManualDataSanRows(rawValues, manualValues);
  const details = readProductDetails(detailValues);
  for (const [id, extra] of manualExtras) {
    const cur = details.get(id) || { active: '', indication: '', imageUrl: '' };
    details.set(id, {
      active: extra.active || cur.active,
      indication: extra.indication || cur.indication,
      imageUrl: extra.imageUrl || cur.imageUrl,
    });
  }
  const result = updateCatalogue(products, values, config.PRICE_MULTIPLIER, config.PRICE_FALLBACKS_VND);
  result.products = result.products.map(p => {
    const extra = manualExtras.get(String(p.productId));
    return extra?.spec ? { ...p, spec: extra.spec } : p;
  });
  result.products = applyAvailabilityCheck(result.products, checkValues);
  let bdStocks = null;
  if (misaValues) {
    const combined = applyCombinedStockRule(result.products, values, checkValues, misaValues, config.MIN_TOTAL_STOCK ?? 10);
    result.products = combined.products;
    bdStocks = combined.bdStocks;
  } else {
    bdStocks = Object.fromEntries(readBdStocks(values, checkValues).stocks);
  }
  validatePriceScale(products, result.products);
  result.products = updateProductDetails(result.products, details);
  const imageValues = [[], ['product_id','sales_region_code','link ảnh URL'],
    ...[...details].map(([id,detail]) => [id,'MIENNAM',detail.imageUrl])];
  const images = await syncImages(root, result.products, imageValues, fetchImpl);
  result.products = images.products;
  result.imageFailures = images.failures;
  result.imagesDownloaded = images.downloaded;
  if (config.PRIVATE_PRICES === true) {
    if (!config.ORDER_API_URL) throw new Error('Missing ORDER_API_URL for private price sync.');
    const priceMap = Object.fromEntries(result.products.map(p => [String(p.productId), p.price]));
    const pushUrl = new URL('/admin/prices', config.ORDER_API_URL).href;
    const pushed = await pushPrivatePrices(priceMap, { url: pushUrl, syncKey: priceSyncKey, bdStocks, fetchImpl });
    result.priceChangedOverride = pushed.priceChanged;
    result.pricesSha256 = pushed.pricesSha256;
    result.products = stripPublicPrices(result.products);
    if (config.MISA_STOCK_SHEET_URL) {
      const misaSnapshot = await fetchMisaSnapshotValues(config, token, fetchImpl);
      const misaPushUrl = new URL('/admin/misa', config.ORDER_API_URL).href;
      result.misaSynced = await pushAuthenticatedMisa(misaSnapshot, { url: misaPushUrl, syncKey: priceSyncKey, fetchImpl });
    }
  }
  result.changes = result.products.filter(p => JSON.stringify(products.find(old => old.productId === p.productId)) !== JSON.stringify(p)).map(p => ({productId:p.productId}));
  const output = renderUpdate(source, html, result);
  await validateAssets(root, output.html, result.products);
  let previous = {};
  try { previous = JSON.parse(await read('data/catalogue-status.json')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  result.audit = buildAudit(products, result, values, output.catalogue, new Date(), previous);
  if (result.changes.length) {
    await writeFile(resolve(root, 'catalogue.js'), output.catalogue, 'utf8');
    await writeFile(resolve(root, 'index.html'), output.html, 'utf8');
  }
  await mkdir(resolve(root, 'data'), {recursive: true});
  await writeFile(resolve(root, 'data/catalogue-status.json'), JSON.stringify(result.audit, null, 2) + '\n');
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const result = await syncPrices();
    const summary = `Checked ${result.products.length} catalogue products; changed ${result.changes.length}; added ${result.added}; contact price ${result.uncertain.length}.`;
    console.log(summary);
    console.log(`Product images downloaded: ${result.imagesDownloaded}; failed: ${result.imageFailures.length}.`);
    for (const failure of result.imageFailures) console.log(`::warning::Product ${failure.productId}: image update failed (${failure.reason}); previous image retained.`);
    for (const id of result.uncertain) console.log(`::warning::Product ${id}: price missing, invalid, or conflicting; using Lien he.`);
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary + '\n');
    console.log(`Source timestamp: ${result.audit.sourceLabel || 'unknown'}; freshness: ${result.audit.freshness}; actual price changes: ${result.audit.priceChanged}.`);
    if (result.audit.freshness !== 'fresh') console.log('::warning::Source timestamp is stale, unknown or in the future; check Data san. A successful read does not prove fresh prices.');
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY,
      `\nSource: ${result.audit.sourceLabel || 'unknown'} (${result.audit.freshness}). Price changes: ${result.audit.priceChanged}. Stock-status changes: ${result.audit.stockStatusChanged}.\n`);
    if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT,
      `report=${JSON.stringify(result.audit)}\ncatalogue_sha=${result.audit.catalogueSha256}\nchecked_at=${result.audit.checkedAt}\n`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
