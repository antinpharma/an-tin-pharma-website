import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { updatePrices, updateCatalogue, updateAvailability, applyAvailabilityCheck, applyCombinedStockRule, mergeManualDataSanRows, readMisaStocks, readProductDetails, updateProductDetails, validatePriceScale, renderUpdate, readWindow, syncPrices, validateAssets } from './sync-prices.mjs';
import { syncImages, imageSources } from './sync-images.mjs';
import sharp from 'sharp';

test('image sync matches southern IDs, caches downloaded files and keeps old images on failure or blank URL', async () => {
  const root = await mkdtemp(join(tmpdir(), 'antin-images-'));
  try {
    const values = [[], ['product_id','sales_region_code','link ảnh URL'],
      [1146,'MIENNAM','https://cdn-gcs.thuocsi.vn/one'],
      [1505,'MIENBAC','https://cdn-gcs.thuocsi.vn/north'],
      [1505,'MIENNAM','']];
    let calls = 0;
    const png = await sharp({create:{width:1200,height:600,channels:3,background:'#ffffff'}}).png().toBuffer();
    const fetchImage = async () => { calls++; return new Response(png,{headers:{'content-type':'image/png'}}); };
    const first = await syncImages(root, products, values, fetchImage);
    assert.equal(first.downloaded,1); assert.equal(calls,1);
    assert.match(first.products[0].image,/^images\/sheet\/[a-f0-9]+\.webp$/);
    assert.equal(first.products[1].image,products[1].image);
    assert.equal((await readFile(join(root,first.products[0].image))).subarray(8,12).toString(),'WEBP');
    const metadata = await sharp(await readFile(join(root,first.products[0].image))).metadata();
    assert.equal(metadata.width,1000); assert.equal(metadata.height,500);
    for(const [field,width] of [['imageThumb',320],['imageRetina',640]]) {
      const size=await sharp(await readFile(join(root,first.products[0][field]))).metadata();
      assert.equal(size.width,width); assert.equal(size.height,width/2);
    }
    const second = await syncImages(root, products, values, fetchImage);
    assert.equal(second.downloaded,0); assert.equal(calls,1);
    assert.equal(second.products[0].imageThumb,first.products[0].imageThumb);
    // A missing thumbnail is repaired from the cached master, without another CDN read.
    await rm(join(root,first.products[0].imageThumb));
    const repaired=await syncImages(root,first.products,values,fetchImage);
    assert.equal(calls,1); assert.equal(repaired.failures.length,0);
    await readFile(join(root,repaired.products[0].imageThumb));
    // Upgrade the old manifest format locally; daily sync must preserve variants thereafter.
    const manifestPath=join(root,'images/sheet/manifest.json');
    const manifest=JSON.parse(await readFile(manifestPath,'utf8'));
    for(const field of ['imageThumb','imageRetina','thumbnails'])delete manifest['1146'][field];
    await writeFile(manifestPath,JSON.stringify(manifest));
    const upgraded=await syncImages(root,products,values,fetchImage);
    assert.equal(upgraded.products[0].imageThumb,first.products[0].imageThumb);assert.equal(calls,1);
    values[2][2] = 'https://cdn-gcs.thuocsi.vn/broken';
    const failed = await syncImages(root, first.products, values, async()=>new Response('<html>error</html>'));
    assert.equal(failed.failures.length,1); assert.equal(failed.products[0].image,first.products[0].image);
    assert.equal(failed.products[0].imageThumb,first.products[0].imageThumb);
    values[2][2] = 'http://127.0.0.1/private';
    assert.equal((await syncImages(root,products,values,fetchImage)).failures.length,1);
    assert.equal(calls,1);
    assert.throws(()=>imageSources([...values,[1146,'MIENNAM','https://cdn-gcs.thuocsi.vn/conflict']]));
  } finally { await rm(root,{recursive:true,force:true}); }
});

const headers = ['product_id', 'sales_region_code', 'product_name', 'brand', 'product_category', 'retail_price_value'];
const table = (...rows) => [['Update: 10h 22/9'], headers, ...rows];
const row = (id, region, price) => [id, region, 'Source name', 'Brand', 'Category', price];
const products = [
  { productId: '1146', name: 'Klenzit-C Gel', price: '108.400đ', spec: 'Tuýp 15g', active: 'Existing data', image: 'logo.svg', visible: true },
  { productId: '1505', name: 'Nexium MUPS 40mg', price: '322.000đ', indication: 'Existing indication', visible: true },
];

test('stock status uses only column G and exact southern IDs, with no leaked stock counts',()=>{
  const stockTable=(...rows)=>[[],[...headers,'Tồn khả dụng'],...rows];
  const values=stockTable([...row(1146,'MIENNAM',113),0],[...row(1146,'MIENBAC',113),99],[...row(1505,'MIENNAM',322),27]);
  const result=updateCatalogue(products,values,1000).products;
  assert.equal(result[0].availability,'out_of_stock');assert.equal(result[1].availability,'in_stock');
  assert.equal(result[0].image,products[0].image);
  assert.equal(Object.hasOwn(result[1],'stock'),false);
  for(const invalid of [undefined,'',null,'0','Đủ hàng',-1,NaN]){
    assert.equal(updateAvailability(products,stockTable([...row(1146,'MIENNAM',113),invalid]))[0].availability,'unknown');
  }
  const conflict=updateAvailability(result,stockTable([...row(1146,'MIENNAM',113),0],[...row(1146,'MIENNAM',113),1]));
  assert.equal(conflict[0].availability,'unknown');assert.equal(conflict[1].availability,'unknown');
  const positiveConflict=updateAvailability(result,stockTable([...row(1146,'MIENNAM',113),5],[...row(1146,'MIENNAM',113),10]));
  assert.equal(positiveConflict[0].availability,'unknown');
  const restocked=updateAvailability(result,stockTable([...row(1146,'MIENNAM',113),2]));
  assert.equal(restocked[0].availability,'in_stock');
  assert.equal(updateCatalogue(result,values,1000).changes.length,0);
});

test('missing southern Check rows mark every absent product sold out and sync column F category', () => {
  const checkHeaders = ['', 'product_id', 'sales_region_code', 'product_name', 'brand', 'product_category'];
  const values = [[], checkHeaders,
    ['unused', '1146', 'MIENNAM', 'Ignore Check name', 'Ignore brand', 'Thuốc kê đơn'],
    ['unused', '1505', 'MIENBAC', 'North name', 'North brand', 'Thuốc không kê đơn']];
  const original = products.map(p => ({...p, category: 'Thực phẩm chức năng', availability:'in_stock'}));
  const result = applyAvailabilityCheck(original, values);
  assert.equal(result.length, original.length);
  assert.equal(result[0].availability, 'in_stock');
  assert.equal(result[0].category, 'Thuốc kê đơn');
  assert.equal(result[0].name, original[0].name);
  assert.deepEqual(result[1], {...original[1], availability:'out_of_stock'});
  assert.deepEqual(applyAvailabilityCheck(original, [values[0],values[1],...values.slice(2).reverse()]), result);
  assert.equal(original[1].availability, 'in_stock');
  assert.equal(original[0].category, 'Thực phẩm chức năng');
  // Blank column F preserves existing category without erasing it.
  const blankCat = [[], checkHeaders, ['unused', '1146', 'MIENNAM', '', '', '']];
  assert.equal(applyAvailabilityCheck(original, blankCat)[0].category, 'Thực phẩm chức năng');
  for (const availability of ['out_of_stock', 'unknown']) {
    assert.equal(applyAvailabilityCheck([{...original[0],availability}],values)[0].availability, availability);
  }
  // After returning to Check, the next successful sync restores the source status and category.
  const restocked = updateCatalogue(result, [[],[...headers,'Tồn khả dụng'],
    [...row(1146,'MIENNAM',113),3],[...row(1505,'MIENNAM',322),2]],1000).products;
  const restored = applyAvailabilityCheck(restocked,[...values,['unused','1505','MIENNAM','','','Thuốc không kê đơn']]);
  assert.equal(restored[1].availability,'in_stock');
  assert.equal(restored[1].category,'Thuốc không kê đơn');
});

test('empty, malformed or failed Check reads cannot turn the whole catalogue into sold out', () => {
  const checkHeaders = ['', 'product_id', 'sales_region_code', 'product_name', 'brand', 'product_category'];
  for (const values of [[],[[],['bad header']],
    [[],['','product_id','sales_region_code'],['','1146','MIENNAM']],
    [[],checkHeaders],
    [[],checkHeaders,['','1505','MIENBAC','','','Thuốc kê đơn']],
    [[],checkHeaders,['','','MIENNAM','','','Thuốc kê đơn']],
    [[],checkHeaders,['','#REF!','MIENNAM','','','Thuốc kê đơn']],
    [[],checkHeaders,['','1146','MIENNAM','','',123]],
    [[],checkHeaders,['','1146','MIENNAM','','','#N/A']],
    [[],checkHeaders,['','1146','MIENNAM','','','Thuốc kê đơn'],['','1146','MIENNAM','','','Thuốc không kê đơn']]]) {
    assert.throws(() => applyAvailabilityCheck(products, values));
  }
});

test('Data san imports only A:G, ignores drifting H:J, keeps old images and uses dong directly', () => {
  const original = structuredClone(products);
  const values = [[], [...headers, 'Check tồn', 'Hoạt chất', 'Chỉ định', 'Ảnh'],
    [...row(1146, 'MIENNAM', 113000), 'PRIVATE STOCK', '', '', 'https://example.com/replacement.jpg'],
    [...row(9001, 'MIENNAM', 322000), 'PRIVATE STOCK', 'Source active', 'Source indication', 'https://example.com/new.jpg'],
    row(9999, 'MIENBAC', 1000),
  ];
  const result = updateCatalogue(products, values, 1);
  assert.equal(result.added, 1);
  assert.equal(result.products.length, 3);
  assert.equal(result.products[0].price, '113.000đ');
  assert.equal(result.products[0].image, products[0].image);
  assert.equal(result.products[0].active, products[0].active);
  assert.equal(result.products[0].spec, products[0].spec);
  assert.equal(result.products[0].name, 'Source name');
  assert.equal(result.products[1].indication, products[1].indication);
  assert.equal(result.products[1].price, 'Liên hệ');
  assert.equal(result.products[2].price, '322.000đ');
  assert.equal(result.products[2].active, '');
  assert.equal(result.products[2].indication, '');
  assert.equal(result.products[2].image, '');
  assert.doesNotMatch(JSON.stringify(result.products), /PRIVATE STOCK|example\.com|9999/);
  assert.deepEqual(products, original);
  assert.equal(updateCatalogue(result.products, values, 1).changes.length, 0);
});

test('catalogue refuses ambiguous metadata and invalid structure, but marks uncertain prices', () => {
  const conflicting = row(1146, 'MIENNAM', 113000);
  conflicting[2] = 'Different name';
  assert.throws(() => updateCatalogue(products, table(row(1146, 'MIENNAM', 113000), conflicting), 1));
  assert.throws(() => updateCatalogue(products, [[], ['product_id', 'sales_region_code', 'retail_price_value'], [1146, 'MIENNAM', 113000]], 1));
  assert.throws(() => updateCatalogue(products, table(row('', 'MIENNAM', 113000)), 1));
  assert.throws(() => updateCatalogue(products, table(row(1146, 'MIENBAC', 113000)), 1));
  assert.throws(() => updateCatalogue([products[0], products[0]], table(row(1146, 'MIENNAM', 113000)), 1));
  const result = updateCatalogue(products, table(row(1146, 'MIENNAM', 113000), row(1146, 'MIENNAM', 114000)), 1);
  assert.equal(result.products[0].price, 'Liên hệ');
});

test('website JavaScript parses and referenced local assets exist', async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  for (const file of ['app.js', 'config.js', 'catalogue.js']) new Script(await readFile(join(root, file), 'utf8'));
  const html = await readFile(join(root, 'index.html'), 'utf8');
  const catalogue = readWindow(await readFile(join(root, 'catalogue.js'), 'utf8'), 'ANTIN_PRODUCTS');
  await validateAssets(root, html, catalogue);
});

test('exact ID and region matching; multiply once; preserve product data', () => {
  const original = structuredClone(products);
  const result = updatePrices(products, table(
    row(1146, 'MIENBAC', 111.411), row(1146, 'MIENNAM', 113),
    row(1505, 'MIENNAM', 322), row(15052, 'MIENNAM', 45.054),
    row(9999, 'MIENNAM', 50),
  ));
  assert.deepEqual(result.products, [{ ...products[0], price: '113.000đ' }, products[1]]);
  assert.deepEqual(products, original);
  assert.equal(result.changes.length, 1);
  assert.equal(result.products.length, 2);
});

test('decimal prices retain dong precision', () => {
  assert.equal(updatePrices([products[0]], table(row(1146, 'MIENNAM', 108.401))).products[0].price, '108.401đ');
});

test('confirmed VND fallback survives daily sync only while the exact southern row is absent', () => {
  const original = [{...products[0], productId:'2986'}, products[1]];
  const fallback = {'2986':21100};
  const source = table(row(2986,'MIENBAC',999),row(1505,'MIENNAM',322));
  const first = updateCatalogue(original,source,1000,fallback);
  assert.equal(first.products[0].price,'21.100đ');
  assert.equal(first.products[0].availability,'unknown');
  assert.deepEqual(first.uncertain,[]);
  assert.equal(updateCatalogue(first.products,source,1000,fallback).changes.length,0);
  assert.equal(updatePrices(original,[...source,row(2986,'MIENNAM',22)],1000,fallback).products[0].price,'22.000đ');
  for (const invalid of ['',0,'22']) {
    assert.equal(updatePrices(original,[...source,row(2986,'MIENNAM',invalid)],1000,fallback).products[0].price,'Liên hệ');
  }
  assert.equal(updatePrices(original,[...source,row(2986,'MIENNAM',22),row(2986,'MIENNAM',23)],1000,fallback).products[0].price,'Liên hệ');
  assert.equal(updatePrices(original,source,1000,{'29860':21100}).products[0].price,'Liên hệ');
  for (const bad of [null,[],{'2986':'21100'},{'2986':21.1},{'2986':0},{'2986':-1},{'2986':Infinity}]) {
    assert.throws(()=>updatePrices(original,source,1000,bad));
  }
});

test('missing, invalid, and conflicting prices become contact, never zero or guessed', () => {
  for (const value of [undefined, '', '113,000', '113', '#N/A', 0, -1, NaN, Infinity, 1e20]) {
    const result = updatePrices(products, table(row(1146, 'MIENNAM', value)));
    assert.deepEqual(result.products.map(p => p.price), ['Liên hệ', 'Liên hệ']);
    assert.deepEqual(result.uncertain, ['1146', '1505']);
  }
  const result = updatePrices(products, table(row(1146, 'MIENNAM', 113), row(1146, 'MIENNAM', 114)));
  assert.equal(result.products[0].price, 'Liên hệ');
  assert.equal(updatePrices(products, table(row(1146, 'MIENNAM', 113), row(1146, 'MIENNAM', 113))).products[0].price, '113.000đ');
});

test('empty/wrong source and duplicate catalogue IDs stop the update', () => {
  for (const values of [[], [['product_id']], table(), table(row(1146, 'MIENBAC', 113))]) {
    assert.throws(() => updatePrices(products, values));
  }
  assert.throws(() => updatePrices([products[0], products[0]], table(row(1146, 'MIENNAM', 113))));
});

test('no-op keeps exact files; changed price changes cache and preserves config script', () => {
  const source = 'window.ANTIN_PRODUCTS = ' + JSON.stringify(products) + ';';
  const html = '<script src="config.js?v=1"></script><script src="catalogue.js?v=old"></script>';
  const unchanged = updatePrices(products, table(row(1146, 'MIENNAM', 108.4), row(1505, 'MIENNAM', 322)));
  assert.deepEqual(renderUpdate(source, html, unchanged), { catalogue: source, html });
  const changed = updatePrices(products, table(row(1146, 'MIENNAM', 113), row(1505, 'MIENNAM', 322)));
  const rendered = renderUpdate(source, html, changed);
  assert.match(rendered.html, /catalogue\.js\?v=[a-f0-9]{12}/);
  assert.match(rendered.html, /config\.js\?v=1/);
  assert.deepEqual(readWindow(rendered.catalogue, 'ANTIN_PRODUCTS'), changed.products);
  assert.throws(() => renderUpdate(source, '<html></html>', changed));
});

test('sync uses authenticated unformatted read; failure leaves files intact; repeat is a no-op', async () => {
  const root = await mkdtemp(join(tmpdir(), 'antin-prices-'));
  try {
    const source = 'window.ANTIN_PRODUCTS = ' + JSON.stringify(products) + ';';
    const html = '<script src="config.js"></script><script src="catalogue.js?v=old"></script>';
    const config = { PRICE_SOURCE_SHEET_URL: 'https://docs.google.com/spreadsheets/d/test-id/edit', PRICE_SHEET_NAME: 'check', PRICE_REGION: 'MIENNAM', PRICE_MULTIPLIER: 1000, DETAIL_SOURCE_SHEET_URL:'https://docs.google.com/spreadsheets/d/backup-id/edit', DETAIL_SHEET_NAME:'Sheet1', AVAILABILITY_CHECK_SHEET_URL:'https://docs.google.com/spreadsheets/d/check-id/edit', AVAILABILITY_CHECK_SHEET_NAME:'Check' };
    await Promise.all(Object.entries({ 'catalogue.js': source, 'index.html': html, 'config.js': 'window.ANTIN_CONFIG = ' + JSON.stringify(config) + ';', 'app.js': '', 'logo.svg': '<svg/>' }).map(([name, text]) => writeFile(join(root, name), text)));
    for (const fetchImpl of [async () => ({ ok: false, status: 403 }), async () => { throw new Error('Network unavailable'); }, async () => ({ ok: true, json: async () => ({ values: [] }) })]) {
      await assert.rejects(syncPrices({ root, token: 'test-only', fetchImpl }));
      assert.equal(await readFile(join(root, 'catalogue.js'), 'utf8'), source);
      assert.equal(await readFile(join(root, 'index.html'), 'utf8'), html);
    }
    const fetchImpl = async (url, options) => {
      assert.equal(url.hostname, 'sheets.googleapis.com');
      assert.equal(url.searchParams.get('valueRenderOption'), 'UNFORMATTED_VALUE');
      assert.equal(options.headers.Authorization, 'Bearer test-only');
      if (url.pathname.includes('/check-id/')) {
        assert.match(decodeURIComponent(url.pathname), /'Check'!A1:F$/);
        return {ok:true,json:async()=>({values:[[],['','product_id','sales_region_code','product_name','brand','product_category'],['',1146,'MIENNAM','','','Thuốc kê đơn']]})};
      }
      if (url.pathname.includes('/backup-id/')) {
        assert.match(decodeURIComponent(url.pathname), /'Sheet1'!A1:J$/);
        return {ok:true,json:async()=>({values:[detailHeaders,[1146,'MIENNAM','','','']]})};
      }
      assert.match(decodeURIComponent(url.pathname), /'check'!A1:G$/);
      return { ok: true, json: async () => ({ values: table(row(1146, 'MIENNAM', 113), row(1505, 'MIENNAM', 322)) }) };
    };
    assert.equal((await syncPrices({ root, token: 'test-only', fetchImpl })).changes.length, 2);
    const after = await readFile(join(root, 'catalogue.js'), 'utf8');
    const status = JSON.parse(await readFile(join(root, 'data/catalogue-status.json'), 'utf8'));
    assert.equal(status.status, 'checked');
    assert.equal(status.priceChanged, 1);
    assert.equal(status.total, 2);
    assert.equal(readWindow(after, 'ANTIN_PRODUCTS')[0].price, '113.000đ');
    assert.equal(readWindow(after, 'ANTIN_PRODUCTS')[0].category, 'Thuốc kê đơn');
    assert.equal(readWindow(after, 'ANTIN_PRODUCTS')[1].availability, 'out_of_stock');
    assert.equal((await syncPrices({ root, token: 'test-only', fetchImpl })).changes.length, 0);
    assert.equal(await readFile(join(root, 'catalogue.js'), 'utf8'), after);
    // A backup-only failure must also leave the previous catalogue and cache intact.
    const afterHtml = await readFile(join(root,'index.html'),'utf8');
    const afterStatus = await readFile(join(root,'data/catalogue-status.json'),'utf8');
    for (const checkResponse of [{ok:false,status:403},{ok:true,json:async()=>({values:[['bad header']]})}]) {
      await assert.rejects(syncPrices({root,token:'test-only',fetchImpl:(url,options)=>url.pathname.includes('/check-id/')?Promise.resolve(checkResponse):fetchImpl(url,options)}));
      assert.equal(await readFile(join(root,'catalogue.js'),'utf8'),after);
      assert.equal(await readFile(join(root,'index.html'),'utf8'),afterHtml);
      assert.equal(await readFile(join(root,'data/catalogue-status.json'),'utf8'),afterStatus);
    }
    for (const backupResponse of [{ok:false,status:403},{ok:true,json:async()=>({values:[['bad header']]})}]) {
      await assert.rejects(syncPrices({root,token:'test-only',fetchImpl:(url,options)=>url.pathname.includes('/backup-id/')?Promise.resolve(backupResponse):fetchImpl(url,options)}));
      assert.equal(await readFile(join(root,'catalogue.js'),'utf8'),after);
      assert.equal(await readFile(join(root,'index.html'),'utf8'),afterHtml);
      assert.equal(await readFile(join(root,'data/catalogue-status.json'),'utf8'),afterStatus);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const detailHeaders = ['product_id','sales_region_code','Hoạt chất','Chỉ định','link ảnh URL'];

test('feed-wide 1000x unit changes stop publication; ordinary price changes and contact prices remain valid',()=>{
  const before = Array.from({length:20},(_,i)=>({productId:String(i),price:'113.000đ'}));
  const after = price=>before.map(p=>({...p,price}));
  assert.throws(()=>validatePriceScale(before,after('113đ')),/1000x/);
  assert.throws(()=>validatePriceScale(before,after('113.000.000đ')),/1000x/);
  assert.doesNotThrow(()=>validatePriceScale(before,after('114.000đ')));
  assert.doesNotThrow(()=>validatePriceScale(before,after('Liên hệ')));
  assert.doesNotThrow(()=>validatePriceScale(before,[{...before[0],price:'113đ'},...before.slice(1)]));
});

test('backup joins exact southern IDs regardless of row order and never supplies price or name', () => {
  const values = [[], [...headers,'Check tồn','Hoạt chất','Chỉ định','link ảnh URL'],
    [...row(1505,'MIENNAM',322000),'PRIVATE STOCK','Wrong drug','Wrong use','https://wrong-image'],
    [...row(1146,'MIENNAM',113000),'PRIVATE STOCK','Shifted active','Shifted use','https://shifted-image'],
    row(9001,'MIENNAM',42000)];
  const backup = [ [...detailHeaders,'retail_price_value','product_name'],
    [1146,'MIENBAC','Northern active','Northern indication','north.jpg',1,'North name'],
    [1146,'MIENNAM','Correct active','Correct use','https://cdn-gcs.thuocsi.vn/1146',999,'Stale name'],
    [9002,'MIENNAM','Backup only','Backup only','','', 'Do not add'],
    [1505,'MIENNAM','','','','','']];
  const priced = updateCatalogue(products,values,1);
  const details = readProductDetails(backup);
  const merged = updateProductDetails(priced.products,details);
  assert.equal(merged[0].active,'Correct active');
  assert.equal(merged[0].indication,'Correct use');
  assert.equal(merged[0].price,'113.000đ');
  assert.equal(merged[0].name,'Source name');
  assert.equal(merged[1].indication,'Existing indication');
  assert.equal(merged[2].active,'');
  assert.equal(merged.length,3);
  assert.doesNotMatch(JSON.stringify(merged),/Wrong|Shifted|Northern|PRIVATE STOCK|Stale name|9002/);
  assert.deepEqual(updateProductDetails(priced.products,readProductDetails([backup[0],...backup.slice(1).reverse()])),merged);
  assert.equal(details.get('1146').imageUrl,'https://cdn-gcs.thuocsi.vn/1146');
  // Existing products missing from the price feed can still receive backup details.
  assert.equal(updateProductDetails(products,details)[0].indication,'Correct use');
});

test('backup rejects conflicting IDs, malformed headers and cell errors before publishing', () => {
  const good=[1146,'MIENNAM','Active','Use','https://cdn-gcs.thuocsi.vn/a'];
  assert.equal(readProductDetails([detailHeaders,good,good]).size,1);
  for (const values of [[],[detailHeaders],[[],detailHeaders,good],
    [[...detailHeaders,'Hoạt chất'],good],
    [detailHeaders,[1146,'MIENBAC','A','I','']],
    [detailHeaders,['','MIENNAM','A','I','']],
    [detailHeaders,[1146,'MIENNAM',123,'I','']],
    [detailHeaders,[1146,'MIENNAM','#REF!','I','']],
    [detailHeaders,good,[1146,'MIENNAM','Other','Use',good[4]]],
    [detailHeaders,good,[1146,'MIENNAM','Active','Use','https://cdn-gcs.thuocsi.vn/b']]]) {
    assert.throws(()=>readProductDetails(values));
  }
});

test('PRIVATE_PRICES pushes prices to Worker, strips price from public catalogue.js, and fails closed on upload error', async () => {
  const root = await mkdtemp(join(tmpdir(), 'antin-private-prices-'));
  try {
    const source = 'window.ANTIN_PRODUCTS = ' + JSON.stringify(products) + ';';
    const html = '<script src="config.js"></script><script src="catalogue.js?v=old"></script>';
    const config = {
      PRICE_SOURCE_SHEET_URL: 'https://docs.google.com/spreadsheets/d/test-id/edit', PRICE_SHEET_NAME: 'check', PRICE_REGION: 'MIENNAM', PRICE_MULTIPLIER: 1000,
      DETAIL_SOURCE_SHEET_URL: 'https://docs.google.com/spreadsheets/d/backup-id/edit', DETAIL_SHEET_NAME: 'Sheet1',
      AVAILABILITY_CHECK_SHEET_URL: 'https://docs.google.com/spreadsheets/d/check-id/edit', AVAILABILITY_CHECK_SHEET_NAME: 'Check',
      ORDER_API_URL: 'https://worker.test/orders', PRIVATE_PRICES: true
    };
    await Promise.all(Object.entries({ 'catalogue.js': source, 'index.html': html, 'config.js': 'window.ANTIN_CONFIG = ' + JSON.stringify(config) + ';', 'app.js': '', 'logo.svg': '<svg/>' })
      .map(([name, text]) => writeFile(join(root, name), text)));
    let uploadedBody = null, uploadStatus = 200;
    const fetchImpl = async (url, options) => {
      if (String(url) === 'https://worker.test/admin/prices') {
        assert.equal(options.headers.Authorization, 'Bearer sync-secret-only');
        uploadedBody = JSON.parse(options.body);
        if (uploadStatus !== 200) return { ok: false, status: uploadStatus };
        return { ok: true, json: async () => ({ ok: true, count: Object.keys(uploadedBody.prices).length, pricesSha256: 'a'.repeat(64), priceChanged: 1, updatedAt: '2026-12-14T06:00:00Z' }) };
      }
      if (url.pathname.includes('/check-id/')) return { ok: true, json: async () => ({ values: [[], ['', 'product_id', 'sales_region_code', 'product_name', 'brand', 'product_category'], ['', 1146, 'MIENNAM', '', '', 'Thuốc kê đơn']] }) };
      if (url.pathname.includes('/backup-id/')) return { ok: true, json: async () => ({ values: [detailHeaders, [1146, 'MIENNAM', '', '', '']] }) };
      return { ok: true, json: async () => ({ values: table(row(1146, 'MIENNAM', 113), row(1505, 'MIENNAM', 322)) }) };
    };
    // Missing key or rejected upload fails closed without touching files.
    await assert.rejects(syncPrices({ root, token: 'test-only', priceSyncKey: '', fetchImpl }), /PRICE_SYNC_KEY/);
    uploadStatus = 403;
    await assert.rejects(syncPrices({ root, token: 'test-only', priceSyncKey: 'sync-secret-only', fetchImpl }), /HTTP 403/);
    assert.equal(await readFile(join(root, 'catalogue.js'), 'utf8'), source);
    // Successful upload strips price from public catalogue.js and records pricesSha256 + priceChanged in status.
    uploadStatus = 200;
    const res = await syncPrices({ root, token: 'test-only', priceSyncKey: 'sync-secret-only', fetchImpl });
    assert.equal(uploadedBody.prices['1146'], '113.000đ');
    assert.equal(uploadedBody.prices['1505'], '322.000đ');
    const published = readWindow(await readFile(join(root, 'catalogue.js'), 'utf8'), 'ANTIN_PRODUCTS');
    assert.ok(published.every(p => !Object.hasOwn(p, 'price')));
    const status = JSON.parse(await readFile(join(root, 'data/catalogue-status.json'), 'utf8'));
    assert.equal(status.priceChanged, 1);
    assert.equal(status.pricesSha256, 'a'.repeat(64));
    assert.equal(res.changes.length, 2);
    // Repeating the same sync makes zero public catalogue changes.
    assert.equal((await syncPrices({ root, token: 'test-only', priceSyncKey: 'sync-secret-only', fetchImpl })).changes.length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('2-warehouse stock rule: Kho Đà Nẵng = max(0, MISA - BD), total = ĐN + BD (< 10 out_of_stock), publishes status only without leaking counts', () => {
  const dsValues = [
    ['Update: 11h 20/12'],
    ['product_id', 'sales_region_code', 'product_name', 'brand', 'product_category', 'retail_price_value', 'Tồn khả dụng'],
    [1146, 'MIENNAM', 'Klenzit', 'Glenmark', 'Thuốc kê đơn', 113, 3],   // MISA=9, BD=3 => ĐN=6, Tổng=9 (< 10 => out_of_stock)
    [1505, 'MIENNAM', 'Nexium', 'Astra', 'Thuốc kê đơn', 322, 23],     // MISA=40, BD=23 => ĐN=17, Tổng=40 (>= 10 => in_stock, both warehouses)
    [2001, 'MIENNAM', 'OnlyDaNang', 'DHG', 'Thuốc kê đơn', 50, 0],     // MISA=10, BD=0 => ĐN=10, Tổng=10 (>= 10 => ĐN in_stock, BD out)
    [2002, 'MIENNAM', 'OnlyBdLag', 'DHG', 'Thuốc kê đơn', 50, 12],     // MISA=5, BD=12 => ĐN=0, Tổng=12 (>= 10 => ĐN out, BD in_stock)
    [2003, 'MIENNAM', 'ExactBd10', 'DHG', 'Thuốc kê đơn', 50, 10],     // MISA=10, BD=10 => ĐN=0, Tổng=10 (>= 10 => ĐN out, BD in_stock)
  ];
  const checkValues = [
    ['', 'Update: 11h 20/12'],
    ['', 'product_id', 'sales_region_code', 'product_name', 'brand', 'product_category'],
    ['', 1146, 'MIENNAM', '', '', 'Thuốc kê đơn'],
    ['', 1505, 'MIENNAM', '', '', 'Thuốc kê đơn'],
    ['', 2002, 'MIENNAM', '', '', 'Thuốc kê đơn'],
    ['', 2003, 'MIENNAM', '', '', 'Thuốc kê đơn'],
    // 2001 intentionally absent from Check Daily -> BD = 0, but MISA = 10 => Kho Đà Nẵng = 10 keeps it in_stock!
  ];
  const misaValues = [
    ['Mã hàng', 'Tên hàng', 'ĐVT', 'SL tồn (API)'],
    ['1146', 'Klenzit', 'Tuýp', 9],
    ['1505', 'Nexium', 'Hộp', 40],
    ['2001', 'OnlyDaNang', 'Hộp', '10'],
    ['2002', 'OnlyBdLag', 'Hộp', 5],
    ['2003', 'ExactBd10', 'Hộp', 10],
  ];
  const list = [
    { productId: '1146', name: 'Klenzit', visible: true },
    { productId: '1505', name: 'Nexium', visible: true },
    { productId: '2001', name: 'OnlyDaNang', visible: true },
    { productId: '2002', name: 'OnlyBdLag', visible: true },
    { productId: '2003', name: 'ExactBd10', visible: true },
  ];
  const { products: out, bdStocks } = applyCombinedStockRule(list, dsValues, checkValues, misaValues, 10);
  assert.equal(out.find(p => p.productId === '1146').availability, 'out_of_stock');
  assert.deepEqual(out.find(p => p.productId === '1146').warehouses, { dn: 'out_of_stock', bd: 'out_of_stock' });
  assert.equal(out.find(p => p.productId === '1505').availability, 'in_stock');
  assert.deepEqual(out.find(p => p.productId === '1505').warehouses, { dn: 'in_stock', bd: 'in_stock' });
  assert.equal(out.find(p => p.productId === '2001').availability, 'in_stock');
  assert.deepEqual(out.find(p => p.productId === '2001').warehouses, { dn: 'in_stock', bd: 'out_of_stock' });
  assert.equal(out.find(p => p.productId === '2002').availability, 'in_stock');
  assert.deepEqual(out.find(p => p.productId === '2002').warehouses, { dn: 'out_of_stock', bd: 'in_stock' });
  assert.equal(out.find(p => p.productId === '2003').availability, 'in_stock');
  assert.deepEqual(out.find(p => p.productId === '2003').warehouses, { dn: 'out_of_stock', bd: 'in_stock' });
  assert.deepEqual(bdStocks, { '1146': 3, '1505': 23, '2001': 0, '2002': 12, '2003': 10 });
  assert.doesNotMatch(JSON.stringify(out), /bdStocks|misaStock|daNangStock|"\d{2}"/);
  assert.equal(readMisaStocks(misaValues).get('1505'), 40);
});

test('syncImages allows Seller Center media host URLs and still rejects arbitrary third-party hosts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'antin-img-seller-'));
  try {
    const png1x1 = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );
    const values = [
      [],
      ['product_id', 'sales_region_code', 'link ảnh URL'],
      ['2001870', 'MIENNAM', 'https://antin-orders.minhtran123hehe.workers.dev/media/0123456789abcdef01234567.png'],
      ['2001871', 'MIENNAM', 'https://api.antinpharma.vn/media/fedcba9876543210fedcba98.png'],
      ['9999', 'MIENNAM', 'https://evil.example.com/pic.png'],
    ];
    const prods = [
      { productId: '2001870', name: 'Ameflu', image: '' },
      { productId: '2001871', name: 'Ameflu API', image: '' },
      { productId: '9999', name: 'BadHost', image: 'images/old.png' },
    ];
    const fakeFetch = async () => new Response(png1x1, { status: 200, headers: { 'content-type': 'image/png' } });
    const res = await syncImages(dir, prods, values, fakeFetch);
    assert.equal(res.downloaded, 2);
    assert.match(res.products.find(p => p.productId === '2001870').image, /^images\/sheet\/[a-f0-9]{32}\.webp$/);
    assert.match(res.products.find(p => p.productId === '2001871').image, /^images\/sheet\/[a-f0-9]{32}\.webp$/);
    assert.equal(res.products.find(p => p.productId === '9999').image, 'images/old.png');
    assert.equal(res.failures.length, 1);
    assert.equal(res.failures[0].productId, '9999');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('syncImages handles concurrent identical image downloads and cached thumbnail reads without file races', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'antin-img-race-'));
  try {
    const png1x1 = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );
    const fakeFetch = async () => new Response(png1x1, { status: 200, headers: { 'content-type': 'image/png' } });
    // Seed one product without thumbnails so its cached read races with fresh concurrent writes of the same hash.
    const seedValues = [[], ['product_id', 'sales_region_code', 'link ảnh URL'], ['3000', 'MIENNAM', 'https://cdn-gcs.thuocsi.vn/shared-0.png']];
    const seeded = await syncImages(dir, [{ productId: '3000', name: 'Seed', image: '' }], seedValues, fakeFetch);
    assert.equal(seeded.downloaded, 1);
    const manifestPath = join(dir, 'images/sheet/manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    delete manifest['3000'].thumbnails;
    delete manifest['3000'].imageThumb;
    delete manifest['3000'].imageRetina;
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

    const count = 12;
    const values = [[], ['product_id', 'sales_region_code', 'link ảnh URL'], ['3000', 'MIENNAM', 'https://cdn-gcs.thuocsi.vn/shared-0.png']];
    const prods = [{ productId: '3000', name: 'Seed', image: '' }];
    for (let i = 1; i <= count; i++) {
      const id = String(3000 + i);
      values.push([id, 'MIENNAM', `https://cdn-gcs.thuocsi.vn/shared-${i}.png`]);
      prods.push({ productId: id, name: `Shared ${i}`, image: '' });
    }
    const res = await syncImages(dir, prods, values, fakeFetch);
    assert.deepEqual(res.failures, []);
    assert.equal(res.downloaded, count);
    for (const p of res.products) {
      assert.match(p.image, /^images\/sheet\/[a-f0-9]{32}\.webp$/);
      assert.match(p.imageThumb, /^images\/sheet\/[a-f0-9]{32}\.webp$/);
      assert.match(p.imageRetina, /^images\/sheet\/[a-f0-9]{32}\.webp$/);
    }
    const files = await readdir(join(dir, 'images/sheet'));
    assert.equal(files.some(name => name.endsWith('.tmp')), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('mergeManualDataSanRows appends brand-new TuThem_GhiDe products while preserving Drive Daily price and Kho BD stock on existing rows', () => {
  const dsValues = [
    ['Update: 11h 20/12'],
    ['product_id', 'sales_region_code', 'product_name', 'brand', 'product_category', 'retail_price_value', 'Tồn khả dụng'],
    [1146, 'MIENNAM', 'Klenzit Daily', 'Glenmark', 'Thuốc kê đơn', 113, 15],
  ];
  const manualValues = [
    ['product_id', 'sales_region_code', 'product_name', 'brand', 'product_category', 'retail_price_value', 'Tồn khả dụng', 'Hoạt chất', 'Chỉ định', 'link ảnh URL', 'Quy cách', 'Chế độ', 'Trạng thái', 'Cập nhật lúc'],
    [2001870, 'MIENNAM', 'Ameflu Day Time OPV (H/120v)', 'OPV', 'Thuốc kê đơn', 104.8, 99, 'Paracetamol', 'Cảm cúm', '', 'Hộp', 'Tự thêm', 'in_stock', '2026-12-20T02:00:00Z'],
    [1146, 'MIENNAM', 'Klenzit-C Override', 'Glenmark', 'Thuốc kê đơn', 125.5, 999, '', '', '', 'Tuýp 15g', 'Ghi đè giá/TT', 'in_stock', '2026-12-20T02:00:00Z'],
  ];
  const { values, manualExtras } = mergeManualDataSanRows(dsValues, manualValues);
  assert.equal(values.length, 4);
  // Existing row 1146 preserves Drive Daily price (113) and real Kho BD stock (15)!
  assert.equal(values[2][5], 113);
  assert.equal(values[2][6], 15);
  // Brand-new product 2001870 is appended with its price (104.8) and BD stock = 0 (never manual 99)!
  assert.equal(values[3][0], '2001870');
  assert.equal(values[3][5], 104.8);
  assert.equal(values[3][6], 0);
  assert.equal(manualExtras.get('2001870').spec, 'Hộp');
  assert.equal(manualExtras.get('1146').spec, 'Tuýp 15g');
});

test('syncPrices loads internal scripts/sync-config.json and pushes authenticated MISA snapshot to /admin/misa', async () => {
  const root = await mkdtemp(join(tmpdir(), 'antin-misa-sync-'));
  try {
    const source = 'window.ANTIN_PRODUCTS = ' + JSON.stringify(products) + ';';
    const html = '<script src="config.js"></script><script src="catalogue.js?v=old"></script>';
    const publicCfg = {
      ORDER_API_URL: 'https://worker.test/orders',
      PRIVATE_PRICES: true,
      ZALO_URL: 'https://zalo.me/test',
    };
    const internalCfg = {
      PRICE_SOURCE_SHEET_URL: 'https://docs.google.com/spreadsheets/d/test-id/edit',
      PRICE_SHEET_NAME: 'check',
      PRICE_REGION: 'MIENNAM',
      PRICE_MULTIPLIER: 1000,
      DETAIL_SOURCE_SHEET_URL: 'https://docs.google.com/spreadsheets/d/backup-id/edit',
      DETAIL_SHEET_NAME: 'Sheet1',
      AVAILABILITY_CHECK_SHEET_URL: 'https://docs.google.com/spreadsheets/d/check-id/edit',
      AVAILABILITY_CHECK_SHEET_NAME: 'Check',
      MISA_STOCK_SHEET_URL: 'https://docs.google.com/spreadsheets/d/misa-id/edit',
      MISA_STOCK_SHEET_NAME: 'TongHop_SKU',
      MISA_DETAIL_SHEET_NAME: 'GiaTon_API',
      MIN_TOTAL_STOCK: 10,
    };
    await mkdir(join(root, 'scripts'), { recursive: true });
    await Promise.all([
      writeFile(join(root, 'catalogue.js'), source),
      writeFile(join(root, 'index.html'), html),
      writeFile(join(root, 'config.js'), 'window.ANTIN_CONFIG = ' + JSON.stringify(publicCfg) + ';'),
      writeFile(join(root, 'scripts/sync-config.json'), JSON.stringify(internalCfg)),
      writeFile(join(root, 'app.js'), ''),
      writeFile(join(root, 'logo.svg'), '<svg/>'),
    ]);
    let misaUploaded = null;
    const fetchImpl = async (url, options) => {
      if (String(url) === 'https://worker.test/admin/prices') {
        const body = JSON.parse(options.body);
        return { ok: true, json: async () => ({ ok: true, count: Object.keys(body.prices).length, pricesSha256: 'b'.repeat(64), priceChanged: 1, updatedAt: '2026-12-20T06:00:00Z' }) };
      }
      if (String(url) === 'https://worker.test/admin/misa') {
        assert.equal(options.headers.Authorization, 'Bearer sync-secret-only');
        misaUploaded = JSON.parse(options.body);
        return { ok: true, json: async () => ({ ok: true, total: 1, inStockCount: 1 }) };
      }
      if (url.pathname.includes('/check-id/')) return { ok: true, json: async () => ({ values: [[], ['', 'product_id', 'sales_region_code', 'product_name', 'brand', 'product_category'], ['', 1146, 'MIENNAM', '', '', 'Thuốc kê đơn']] }) };
      if (url.pathname.includes('/backup-id/')) return { ok: true, json: async () => ({ values: [detailHeaders, [1146, 'MIENNAM', '', '', '']] }) };
      if (url.pathname.includes('/misa-id/')) {
        if (decodeURIComponent(url.pathname).includes('GiaTon_API')) {
          return { ok: true, json: async () => ({ values: [['Mã hàng', 'Kho', 'SL tồn', 'Cập nhật lúc'], ['1146', 'Kho ĐN', '50', '20/12/2026 10:00']] }) };
        }
        return { ok: true, json: async () => ({ values: [['Mã hàng', 'Tên hàng', 'ĐVT', 'SL tồn (API)'], ['1146', 'Klenzit-C', 'Tuýp', 50]] }) };
      }
      return { ok: true, json: async () => ({ values: table(row(1146, 'MIENNAM', 113), row(1505, 'MIENNAM', 322)) }) };
    };
    const res = await syncPrices({ root, token: 'test-only', priceSyncKey: 'sync-secret-only', fetchImpl });
    assert.equal(res.misaSynced?.ok, true);
    assert.equal(misaUploaded.summaryRows.length, 2);
    assert.equal(misaUploaded.detailRows.length, 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
