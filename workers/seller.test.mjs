import test from 'node:test';
import assert from 'node:assert/strict';
import worker, {OrderReceiver} from './orders.mjs';
import {
  validateProductId, formatPriceVnd, sanitizeImageUrl, detectImageType,
  toPublicOverlayItem, mergePricesWithSeller, mergeCatalogueWithSeller,
  parseMisaInventoryCsv, validateSheetWebhookUrl, buildSheetSyncPayloadItem,
  computeAffiliateReport,
} from './seller.mjs';

function makeStorage(initial = []) {
  const data = new Map(initial);
  let alarm = null;
  let queue = Promise.resolve();
  return {
    data,
    storage: {
      get: async key => data.get(key),
      put: async (key, value) => { data.set(key, value); },
      delete: async keys => {
        if (Array.isArray(keys)) { for (const k of keys) data.delete(k); }
        else data.delete(keys);
      },
      list: async ({prefix = '', limit = 500, startAfter} = {}) => {
        const sorted = [...data.entries()]
          .filter(([k]) => k.startsWith(prefix) && (!startAfter || k > startAfter))
          .sort(([a], [b]) => a.localeCompare(b))
          .slice(0, limit);
        return new Map(sorted);
      },
      getAlarm: async () => alarm,
      setAlarm: async value => { alarm = value; },
    },
    blockConcurrencyWhile: fn => {
      const result = queue.then(fn);
      queue = result.catch(() => {});
      return result;
    },
  };
}

const baseCatalogue = [
  {productId: '1146', name: 'Klenzit-C Gel', brand: 'Glenmark', category: 'Thuốc kê đơn', spec: 'Tuýp 15g', active: 'Adapalene', indication: 'Mụn', image: 'images/sheet/a.webp', imageThumb: 'images/sheet/at.webp', visible: true, availability: 'in_stock'},
  {productId: '1505', name: 'Nexium Mups 40mg', brand: 'Astrazeneca', category: 'Thuốc kê đơn', spec: 'H/14v', active: 'Esomeprazole', indication: 'GERD', image: 'images/sheet/b.webp', visible: true, availability: 'out_of_stock'},
];

const validWebpBytes = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
  0x0e, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
]);

function makeEnv(stateObj, extra = {}) {
  const receiver = new OrderReceiver(stateObj, {
    ZALO_BOT_TOKEN: '123:test-token',
    CATALOGUE_URL: 'https://catalogue.test/catalogue.js',
    ALLOWED_ORIGIN: 'https://antinpharma.vn,https://sellercenter.antinpharma.vn',
    SELLER_ADMIN_USER: 'antinpharma',
    SELLER_ADMIN_PASSWORD: 'SuperSecretPassword123',
    PRICE_SYNC_KEY: 'sync-secret',
    ...extra,
  });
  return {
    receiver,
    env: {
      ZALO_BOT_TOKEN: '123:test-token',
      CATALOGUE_URL: 'https://catalogue.test/catalogue.js',
      ALLOWED_ORIGIN: 'https://antinpharma.vn,https://sellercenter.antinpharma.vn',
      SELLER_ADMIN_USER: 'antinpharma',
      SELLER_ADMIN_PASSWORD: 'SuperSecretPassword123',
      PRICE_SYNC_KEY: 'sync-secret',
      ...extra,
      ORDERS: {
        idFromName: () => 'singleton',
        get: () => receiver,
      },
      ACCOUNTS: {
        idFromName: () => 'accounts',
        get: () => ({
          fetch: async () => Response.json({ok: true, profile: {id: 'cust-1', name: 'Khách hàng', phone: '0905561550', address: '123 Lê Lợi', ward: 'Bến Nghé', province: 'TP.HCM'}}),
        }),
      },
    },
  };
}

const sellerPost = (env, path, body = {}, token = '', origin = 'https://sellercenter.antinpharma.vn') =>
  worker.fetch(new Request(`https://worker.test${path}`, {
    method: 'POST',
    headers: {
      Origin: origin,
      'Content-Type': 'application/json',
      'CF-Connecting-IP': '1.2.3.4',
      ...(token ? {Authorization: `Bearer ${token}`} : {}),
    },
    body: JSON.stringify(body),
  }), env);

test('validation helpers normalize IDs, prices, image URLs and image magic bytes', () => {
  assert.equal(validateProductId('  AT-1001 '), 'AT-1001');
  assert.equal(validateProductId('3091'), '3091');
  assert.throws(() => validateProductId('../bad'));
  assert.throws(() => validateProductId(''));

  assert.equal(formatPriceVnd(185000), '185.000đ');
  assert.equal(formatPriceVnd('185.000đ'), '185.000đ');
  assert.equal(formatPriceVnd('185,000 VND'), '185.000đ');
  assert.equal(formatPriceVnd('Liên hệ'), 'Liên hệ');
  assert.equal(formatPriceVnd('lien he'), 'Liên hệ');
  assert.throws(() => formatPriceVnd(-500));
  assert.throws(() => formatPriceVnd('abc'));

  assert.equal(sanitizeImageUrl('https://cdn-gcs.thuocsi.vn/img/a.png'), 'https://cdn-gcs.thuocsi.vn/img/a.png');
  assert.equal(sanitizeImageUrl('/media/0123456789abcdef01234567.webp'), '/media/0123456789abcdef01234567.webp');
  assert.equal(sanitizeImageUrl('images/sheet/abc.webp'), 'images/sheet/abc.webp');
  assert.throws(() => sanitizeImageUrl('javascript:alert(1)'));
  assert.throws(() => sanitizeImageUrl('http://insecure.test/a.jpg'));
  assert.throws(() => sanitizeImageUrl('images/../secret.txt'));

  assert.deepEqual(detectImageType(validWebpBytes), {ext: 'webp', mime: 'image/webp'});
  assert.throws(() => detectImageType(new TextEncoder().encode('<svg onload=alert(1)></svg>')));
});

test('seller auth enforces credentials, rate limit, password rotation and logout', async () => {
  // Fail-closed if SELLER_ADMIN_PASSWORD not configured
  const unconfigured = makeEnv(makeStorage(), {SELLER_ADMIN_PASSWORD: ''});
  assert.equal((await sellerPost(unconfigured.env, '/seller/login', {username: 'antinpharma', password: 'abc'})).status, 503);

  const st = makeStorage();
  const {env} = makeEnv(st);

  // Disallowed origin blocked
  const badOrigin = await sellerPost(env, '/seller/login', {username: 'antinpharma', password: 'SuperSecretPassword123'}, '', 'https://evil.test');
  assert.equal(badOrigin.status, 403);

  // Unauthenticated access rejected
  assert.equal((await sellerPost(env, '/seller/bootstrap', {})).status, 401);

  // Wrong password 8 times triggers 429
  for (let i = 0; i < 8; i++) {
    const r = await sellerPost(env, '/seller/login', {username: 'antinpharma', password: 'wrong'});
    assert.equal(r.status, 401);
  }
  assert.equal((await sellerPost(env, '/seller/login', {username: 'antinpharma', password: 'SuperSecretPassword123'})).status, 429);

  // Clear rate limit, login twice to test session revocation on password change
  st.data.clear();
  const login1 = await (await sellerPost(env, '/seller/login', {username: 'antinpharma', password: 'SuperSecretPassword123'})).json();
  const login2 = await (await sellerPost(env, '/seller/login', {username: 'antinpharma', password: 'SuperSecretPassword123'})).json();
  assert.equal(login1.ok, true);
  assert.match(login1.token, /^[a-f0-9]{64}$/);

  assert.equal((await sellerPost(env, '/seller/me', {}, login1.token)).status, 200);
  // Change password using session 1 -> revokes session 2
  const pwdChange = await sellerPost(env, '/seller/password', {currentPassword: 'SuperSecretPassword123', newPassword: 'NewStrongPassword456'}, login1.token);
  assert.equal(pwdChange.status, 200);
  assert.equal((await sellerPost(env, '/seller/me', {}, login2.token)).status, 401);
  assert.equal((await sellerPost(env, '/seller/me', {}, login1.token)).status, 200);

  // Old password no longer works; new password works
  assert.equal((await sellerPost(env, '/seller/login', {username: 'antinpharma', password: 'SuperSecretPassword123'})).status, 401);
  assert.equal((await sellerPost(env, '/seller/login', {username: 'antinpharma', password: 'NewStrongPassword456'})).status, 200);

  // Logout invalidates session 1
  assert.equal((await sellerPost(env, '/seller/logout', {}, login1.token)).status, 200);
  assert.equal((await sellerPost(env, '/seller/me', {}, login1.token)).status, 401);
});

test('public overlay never exposes private prices or internal notes; prices and orders merge realtime', async t => {
  const sentMessages = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === 'https://catalogue.test/catalogue.js') {
      return new Response('window.ANTIN_PRODUCTS = ' + JSON.stringify(baseCatalogue) + ';');
    }
    sentMessages.push(JSON.parse(options.body));
    return Response.json({ok: true, result: {message_id: 'msg-1'}});
  });

  const st = makeStorage([
    ['owner', 'owner-chat'],
    ['prices:current', {version: 1, updatedAt: '2026-12-14T10:00:00.000Z', pricesSha256: 'a'.repeat(64), count: 2, prices: {'1146': '100.000đ', '1505': '220.000đ'}}],
  ]);
  const {env} = makeEnv(st);
  const {token} = await (await sellerPost(env, '/seller/login', {username: 'antinpharma', password: 'SuperSecretPassword123'})).json();

  // 1. Add a custom product with price, note, group and department
  const saveCustom = await sellerPost(env, '/seller/product/save', {
    productId: 'AT-9001',
    mode: 'custom',
    name: 'Vitamin C 500mg An Tín',
    brand: 'DHG Pharma',
    category: 'Thực phẩm chức năng',
    spec: 'Hộp 100 viên',
    price: 95000,
    availability: 'in_stock',
    visible: true,
    active: 'Acid ascorbic 500mg',
    indication: 'Bổ sung vitamin C',
    group: 'supp-vitamins',
    departments: ['nutrition'],
    note: 'Giá nhập kho nội bộ 65k - bí mật',
  }, token);
  assert.equal(saveCustom.status, 200);

  // 2. Override 1146: change price manually & hide it (Ngưng bán)
  const hide1146 = await sellerPost(env, '/seller/product/save', {
    productId: '1146',
    mode: 'override',
    visible: false,
    priceMode: 'manual',
    price: '125.000đ',
    note: 'Tạm ẩn để kiểm hàng',
  }, token);
  assert.equal(hide1146.status, 200);

  // 3. Override 1505: change price manually — stock MUST still stay strictly out_of_stock from 2-warehouse rule!
  const edit1505 = await sellerPost(env, '/seller/product/save', {
    productId: '1505',
    mode: 'override',
    visible: true,
    stockMode: 'manual',
    availability: 'in_stock',
    priceMode: 'manual',
    price: 235000,
  }, token);
  assert.equal(edit1505.status, 200);
  const edit1505Json = await edit1505.json();
  assert.equal(edit1505Json.item.stockMode, 'auto');
  assert.equal(edit1505Json.item.availability, null);
  assert.equal(edit1505Json.item.sheetPriceAtEdit, '220.000đ');

  // Verify public GET /catalog/overlay has NO prices, NO internal notes, and NO manual stock override on 1505!
  const overlayRes = await worker.fetch(new Request('https://worker.test/catalog/overlay', {method: 'GET'}), env);
  assert.equal(overlayRes.status, 200);
  const overlay = await overlayRes.json();
  assert.equal(overlay.ok, true);
  assert.equal(overlay.items['AT-9001'].name, 'Vitamin C 500mg An Tín');
  assert.equal(overlay.items['AT-9001'].price, undefined);
  assert.equal(overlay.items['AT-9001'].note, undefined);
  assert.equal(overlay.items['1146'].visible, false);
  assert.equal(overlay.items['1146'].price, undefined);
  assert.equal(overlay.items['1505'].availability, undefined);

  // Verify authenticated POST /prices merges Sheet + Seller overrides + Custom product
  const pricesRes = await worker.fetch(new Request('https://worker.test/prices', {
    method: 'POST',
    headers: {Origin: 'https://antinpharma.vn', 'Content-Type': 'application/json', Authorization: 'Bearer ' + 'f'.repeat(64)},
    body: '{}',
  }), env);
  assert.equal(pricesRes.status, 200);
  const pricesData = await pricesRes.json();
  assert.equal(pricesData.prices['AT-9001'], '95.000đ');
  assert.equal(pricesData.prices['1146'], '125.000đ');
  assert.equal(pricesData.prices['1505'], '235.000đ');

  // Verify hidden product 1146 AND out-of-stock 1505 are rejected by POST /orders (409)
  const orderHidden = await worker.fetch(new Request('https://worker.test/orders', {
    method: 'POST',
    headers: {Origin: 'https://antinpharma.vn', 'Content-Type': 'application/json', Authorization: 'Bearer ' + 'f'.repeat(64)},
    body: JSON.stringify({requestId: 'e387f966-064c-4fd5-8f6b-85ea1dc21ac6', customer: {name: 'Khách', phone: '0905561550'}, items: [{productId: '1146', quantity: 1}]}),
  }), env);
  assert.equal(orderHidden.status, 409);

  const orderOut1505 = await worker.fetch(new Request('https://worker.test/orders', {
    method: 'POST',
    headers: {Origin: 'https://antinpharma.vn', 'Content-Type': 'application/json', Authorization: 'Bearer ' + 'f'.repeat(64)},
    body: JSON.stringify({requestId: 'b387f966-064c-4fd5-8f6b-85ea1dc21ac8', customer: {name: 'Khách', phone: '0905561550'}, items: [{productId: '1505', quantity: 1}]}),
  }), env);
  assert.equal(orderOut1505.status, 409);

  // Unhide 1146 (in_stock by 2-warehouse catalogue) -> succeeds in POST /orders with manual overridden price 125.000đ + custom AT-9001 95.000đ!
  await sellerPost(env, '/seller/product/save', {productId: '1146', mode: 'override', visible: true}, token);
  const orderOk = await worker.fetch(new Request('https://worker.test/orders', {
    method: 'POST',
    headers: {Origin: 'https://antinpharma.vn', 'Content-Type': 'application/json', Authorization: 'Bearer ' + 'f'.repeat(64)},
    body: JSON.stringify({
      requestId: 'a387f966-064c-4fd5-8f6b-85ea1dc21ac7',
      customer: {name: 'Khách', phone: '0905561550'},
      items: [{productId: 'AT-9001', quantity: 2}, {productId: '1146', quantity: 1}],
    }),
  }), env);
  assert.equal(orderOk.status, 200);
  assert.equal(sentMessages.length, 1);
  assert.match(sentMessages[0].text, /Vitamin C 500mg An Tín/);
  assert.match(sentMessages[0].text, /190\.000đ/);
  assert.match(sentMessages[0].text, /125\.000đ/);
  assert.match(sentMessages[0].text, /315\.000đ/);

  // Verify /seller/orders returns the recorded order history
  const ordersRes = await (await sellerPost(env, '/seller/orders', {}, token)).json();
  assert.equal(ordersRes.ok, true);
  assert.equal(ordersRes.orders.length, 1);
  assert.equal(ordersRes.orders[0].requestId, 'a387f966-064c-4fd5-8f6b-85ea1dc21ac7');

  // Verify /seller/product/reset restores 1505 back to Sheet price (220.000đ)
  await sellerPost(env, '/seller/product/reset', {productId: '1505'}, token);
  const pricesAfterReset = await (await worker.fetch(new Request('https://worker.test/prices', {
    method: 'POST',
    headers: {Origin: 'https://antinpharma.vn', 'Content-Type': 'application/json', Authorization: 'Bearer ' + 'f'.repeat(64)},
    body: '{}',
  }), env)).json();
  assert.equal(pricesAfterReset.prices['1505'], '220.000đ');
});

test('media upload, bulk actions, drafts and reference pool search work end-to-end', async () => {
  const st = makeStorage([
    ['prices:current', {version: 1, updatedAt: '2026-12-14T10:00:00.000Z', pricesSha256: 'a'.repeat(64), count: 2, prices: {'1146': '100.000đ', '1505': 'Liên hệ'}}],
  ]);
  const {env} = makeEnv(st);
  const {token} = await (await sellerPost(env, '/seller/login', {username: 'antinpharma', password: 'SuperSecretPassword123'})).json();

  // Media upload
  const b64 = Buffer.from(validWebpBytes).toString('base64');
  const upload = await (await sellerPost(env, '/seller/media/upload', {dataBase64: `data:image/webp;base64,${b64}`}, token)).json();
  assert.equal(upload.ok, true);
  assert.match(upload.path, /^\/media\/[a-f0-9]{24}\.webp$/);
  assert.equal(upload.url, `https://worker.test${upload.path}`);

  // Fetch uploaded media publicly
  const mediaRes = await worker.fetch(new Request(upload.url, {method: 'GET'}), env);
  assert.equal(mediaRes.status, 200);
  assert.equal(mediaRes.headers.get('Content-Type'), 'image/webp');
  assert.equal(mediaRes.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.deepEqual(new Uint8Array(await mediaRes.arrayBuffer()), validWebpBytes);

  // Reject non-image SVG
  const badUpload = await sellerPost(env, '/seller/media/upload', {dataBase64: Buffer.from('<svg></svg>').toString('base64')}, token);
  assert.equal(badUpload.status, 400);

  // Bulk adjust price +10% -> 1146 becomes 110.000đ, 1505 (Liên hệ) skipped
  const adj = await (await sellerPost(env, '/seller/product/bulk', {action: 'adjust_price', productIds: ['1146', '1505'], percent: 10, roundStep: 100}, token)).json();
  assert.equal(adj.count, 1);
  assert.equal(adj.skipped, 1);
  assert.equal(adj.items[0].price, '110.000đ');

  // Draft save & auto-delete when publishing product
  const draft = await (await sellerPost(env, '/seller/draft/save', {draftId: 'my-draft-1', productId: 'AT-2', name: 'Nháp thuốc'}, token)).json();
  assert.equal(draft.ok, true);
  await sellerPost(env, '/seller/product/save', {draftId: 'my-draft-1', productId: 'AT-2', mode: 'custom', name: 'Thuốc chính thức', price: 50000}, token);
  assert.equal(st.data.get('seller:draft:my-draft-1'), undefined);

  // Reference pool import & Vietnamese accent-insensitive search
  const imp = await (await sellerPost(env, '/seller/pool/import', {
    replace: true,
    items: [
      {productId: '3091', name: 'Nexium 20mg astrazeneca (h/28v)', brand: 'Astrazeneca', sellPrice: '185.000đ', region: 'Nam Bộ', status: 'Đang bán'},
      {productId: '9726', name: 'Gerdogyl nghệ an (h/20v)', brand: 'Nghệ An', sellPrice: 18400, region: 'Nam Bộ', status: 'Có giới hạn'},
    ],
  }, token)).json();
  assert.equal(imp.imported, 2);

  const search = await (await sellerPost(env, '/seller/pool/search', {q: 'nghe an'}, token)).json();
  assert.equal(search.total, 1);
  assert.equal(search.items[0].productId, '9726');
  assert.equal(search.items[0].sellPrice, '18.400đ');

  // Merge helpers pure check
  const mergedPrices = mergePricesWithSeller({'1146': '90.000đ'}, [{productId: '1146', mode: 'override', priceMode: 'manual', price: '110.000đ'}]);
  assert.equal(mergedPrices['1146'], '110.000đ');
  const mergedCat = mergeCatalogueWithSeller(baseCatalogue, [{productId: '1146', mode: 'override', image: 'https://cdn-gcs.thuocsi.vn/new.webp'}]);
  assert.equal(mergedCat[0].image, 'https://cdn-gcs.thuocsi.vn/new.webp');
  assert.equal(mergedCat[0].imageThumb, '');
  assert.equal(toPublicOverlayItem({productId: '1', mode: 'custom', price: '50.000đ', note: 'secret'}).price, undefined);
});

test('MISA inventory endpoint requires admin auth, parses TongHop_SKU + GiaTon_API and caches cleanly', async t => {
  const summaryCsv = [
    'Mã hàng,Tên hàng,ĐVT,SL tồn (API),Giá trị tồn (API),Đơn giá vốn tồn (API),Đơn giá gốc (API),Đơn giá nhập thực tế,Ngày nhập gần nhất,Đơn giá hóa đơn,Đơn giá bán gần nhất,Ngày xuất gần nhất,Giá XK TB 30 ngày,Giá XK TB 60 ngày,Giá NK TB 30 ngày,Giá NK TB 60 ngày,Giá NK TB 90 ngày,SL xuất 30 ngày,SL xuất 60 ngày,Hạn SD gần nhất',
    '7361,"Cefuroxim 500mg Vidipha (h/100v)",Hộp,11.070,2.635.871.543,238.109,238.145,238.145,30/10/2026,280.000,242.762,14/12/2026,238.109,238.109,,238.109,238.109,913,913,17/09/2029',
    '009,"L-ornithine, hộp mềm (h/60v)",Hộp,0,0,75.000,72.685,,,,,,,,,,,,0,0,',
  ].join('\n');
  const detailCsv = [
    'Mã hàng,Tên hàng,ĐVT,Kho,Số lô,Hạn SD,SL tồn,Giá trị tồn,Đơn giá vốn tồn (API),Đơn giá gốc (API),Giá bán 1 (API),Cập nhật lúc',
    '7361,"Cefuroxim 500mg Vidipha (h/100v)",Hộp,"Kho Vật tư y tế + Thuốc",LO1,17/09/2029,11.070,2.635.871.543,238.109,238.145,,15/12/2026 12:10',
    '009,"L-ornithine, hộp mềm (h/60v)",Hộp,"Kho Thực phẩm chức năng + Mỹ phẩm",,,0,0,75.000,72.685,,15/12/2026 12:10',
  ].join('\n');

  const parsed = parseMisaInventoryCsv(summaryCsv, detailCsv);
  assert.equal(parsed.total, 2);
  assert.equal(parsed.inStockCount, 1);
  assert.equal(parsed.updatedAt, '15/12/2026 12:10');
  assert.equal(parsed.items[0].code, '7361');
  assert.equal(parsed.items[0].stock, 11070);
  assert.equal(parsed.items[0].costPrice, 238109);
  assert.equal(parsed.items[0].lastSellPrice, 242762);
  assert.deepEqual(parsed.items[0].warehouses, ['Kho Vật tư y tế + Thuốc']);
  assert.equal(parsed.items[1].name, 'L-ornithine, hộp mềm (h/60v)');

  let fetches = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    fetches++;
    if (String(url).includes('gid=1348180310')) return new Response(summaryCsv);
    if (String(url).includes('gid=838681155')) return new Response(detailCsv);
    if (String(url).includes('/data/catalogue-status.json')) {
      return Response.json({checkedAt: '2026-12-20T04:17:00.000Z', sourceLabel: '20/12/2026'});
    }
    return new Response('not found', {status: 404});
  });

  const st = makeStorage();
  const {env} = makeEnv(st, {MISA_SHEET_ID: '1fxi9eZOEHIfXnhJiXmzj8sBtdUQz-EQMqoOz1P-1_OE', MISA_SUMMARY_GID: '1348180310', MISA_DETAIL_GID: '838681155'});

  // Preflight OPTIONS caches CORS for 24 hours to eliminate redundant preflights
  const preflight = await worker.fetch(new Request('https://worker.test/seller/bootstrap', {
    method: 'OPTIONS',
    headers: {Origin: 'https://sellercenter.antinpharma.vn'},
  }), env);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Max-Age'), '86400');

  // Must require Seller Center admin login
  assert.equal((await sellerPost(env, '/seller/misa', {})).status, 401);

  const {token} = await (await sellerPost(env, '/seller/login', {username: 'antinpharma', password: 'SuperSecretPassword123'})).json();
  const res1 = await (await sellerPost(env, '/seller/misa', {refresh: true}, token)).json();
  assert.equal(res1.ok, true);
  assert.equal(res1.total, 2);
  assert.equal(res1.cached, false);
  assert.equal(fetches, 2);

  // Persistent MISA stock map & chunked metadata are stored in DO storage
  assert.deepEqual((await st.storage.get('seller:misa:stocks'))?.stocks, {'7361': 11070, '009': 0});
  assert.equal((await st.storage.get('seller:misa:meta'))?.chunkCount, 1);

  // Second call hits cache without extra fetches
  const res2 = await (await sellerPost(env, '/seller/misa', {}, token)).json();
  assert.equal(res2.cached, true);
  assert.equal(fetches, 2);

  // Lightweight bootstrap returns misaStocks + misaSummary + sheetSyncStatus without proxying catalogue.js
  const bootLite = await (await sellerPost(env, '/seller/bootstrap', {includeCatalogue: false, includeStatus: true}, token)).json();
  assert.equal(bootLite.ok, true);
  assert.equal(bootLite.baseProducts, null);
  assert.deepEqual(bootLite.misaStocks, {'7361': 11070, '009': 0});
  assert.equal(bootLite.misaSummary.total, 2);
  assert.equal(bootLite.misaSummary.inStockCount, 1);
  assert.equal(bootLite.sheetSyncStatus?.sourceLabel, '20/12/2026');

  // catalogueEtag deduplication returns baseProducts on first call, then baseProductsUnchanged: true when ETag matches
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('catalogue.js')) {
      return new Response('window.ANTIN_PRODUCTS=[{"productId":"1146","name":"Test","visible":true}];', {headers: {ETag: '"v1"'}});
    }
    return new Response('not found', {status: 404});
  });
  const bootFull = await (await sellerPost(env, '/seller/bootstrap', {includeCatalogue: true}, token)).json();
  assert.equal(bootFull.baseProducts.length, 1);
  assert.equal(bootFull.baseProductsUnchanged, false);
  assert.match(bootFull.catalogueEtag, /^[a-f0-9]{24}$/);

  const bootDedupe = await (await sellerPost(env, '/seller/bootstrap', {includeCatalogue: true, catalogueEtag: bootFull.catalogueEtag}, token)).json();
  assert.equal(bootDedupe.baseProducts, null);
  assert.equal(bootDedupe.baseProductsUnchanged, true);
  assert.equal(bootDedupe.catalogueEtag, bootFull.catalogueEtag);
});

test('POST /admin/prices stores private bdStocks for /seller/bootstrap without leaking publicly', async () => {
  const st = makeStorage();
  const {env} = makeEnv(st);

  // Reject negative or non-integer bdStocks
  const badStockRes = await worker.fetch(new Request('https://worker.test/admin/prices', {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Authorization: 'Bearer sync-secret'},
    body: JSON.stringify({prices: {'1146': '100.000đ'}, bdStocks: {'1146': -2}}),
  }), env);
  assert.equal(badStockRes.status, 400);

  // Accept valid prices + bdStocks
  const syncRes = await worker.fetch(new Request('https://worker.test/admin/prices', {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Authorization: 'Bearer sync-secret'},
    body: JSON.stringify({
      prices: {'1146': '100.000đ', '1505': '220.000đ'},
      bdStocks: {'1146': 3, '1505': 23},
      updatedAt: '2026-12-15T10:00:00.000Z',
    }),
  }), env);
  assert.equal(syncRes.status, 200);
  const syncJson = await syncRes.json();
  assert.equal(syncJson.ok, true);
  assert.equal(syncJson.bdStockCount, 2);

  // Authenticated Seller Center bootstrap receives bdStocks + minTotalStock = 10
  const {token} = await (await sellerPost(env, '/seller/login', {username: 'antinpharma', password: 'SuperSecretPassword123'})).json();
  const bootRes = await (await sellerPost(env, '/seller/bootstrap', {}, token)).json();
  assert.equal(bootRes.ok, true);
  assert.deepEqual(bootRes.bdStocks, {'1146': 3, '1505': 23});
  assert.match(bootRes.bdStocksUpdatedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(bootRes.minTotalStock, 10);

  // Public overlay & customer /prices must NEVER expose bdStocks
  const overlayJson = await (await worker.fetch(new Request('https://worker.test/catalog/overlay', {
    method: 'GET',
    headers: {Origin: 'https://antinpharma.vn'},
  }), env)).json();
  assert.equal(overlayJson.bdStocks, undefined);

  const custPricesJson = await (await worker.fetch(new Request('https://worker.test/prices', {
    method: 'POST',
    headers: {Origin: 'https://antinpharma.vn', 'Content-Type': 'application/json', Authorization: 'Bearer ' + 'f'.repeat(64)},
    body: '{}',
  }), env)).json();
  assert.equal(custPricesJson.bdStocks, undefined);

  // Alphanumeric custom product IDs (e.g. AT1001) are accepted by /admin/prices once synced to Data san
  const customIdPriceRes = await worker.fetch(new Request('https://worker.test/admin/prices', {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Authorization: 'Bearer sync-secret'},
    body: JSON.stringify({prices: {'1146': '100.000đ', AT1001: '104.800đ'}}),
  }), env);
  assert.equal(customIdPriceRes.status, 200);
});

test('Drive Data san sheet sync auto-pushes custom products, supports arbitrary overrides and manual warehouse control', async t => {
  // Webhook URL validation blocks non-Google-Apps-Script targets
  assert.equal(validateSheetWebhookUrl('https://script.google.com/macros/s/AKfycbx1234567890abcdefghij/exec'), 'https://script.google.com/macros/s/AKfycbx1234567890abcdefghij/exec');
  assert.throws(() => validateSheetWebhookUrl('https://evil.example.com/hook'), /Apps Script/);
  assert.throws(() => validateSheetWebhookUrl('http://script.google.com/macros/s/AKfycbx1234567890abcdefghij/exec'), /Apps Script/);

  // Payload builder formats Data san col F in thousands (PRICE_MULTIPLIER=1000) and Backup 1 in whole VND, always using real bdStocks
  const row = buildSheetSyncPayloadItem('2001870', {
    item: {
      productId: '2001870', mode: 'custom', name: 'Ameflu Day Time OPV (H/120v)', brand: 'OPV',
      category: 'Thuốc không kê đơn', price: '104.800đ', priceMode: 'manual', availability: 'in_stock',
      active: 'Paracetamol 500mg', indication: 'Giảm triệu chứng cảm cúm', image: '/media/0123456789abcdef01234567.webp',
    },
    bdStocks: {'2001870': 15},
    workerOrigin: 'https://antin-orders.minhtran123hehe.workers.dev',
  });
  assert.equal(row.priceVnd, 104800);
  assert.equal(row.priceThousands, 104.8);
  assert.equal(row.bdStock, 15);
  assert.equal(row.imageUrl, 'https://antin-orders.minhtran123hehe.workers.dev/media/0123456789abcdef01234567.webp');

  const st = makeStorage([
    ['prices:current', {version: 1, updatedAt: '2026-12-20T01:00:00.000Z', pricesSha256: 'a'.repeat(64), count: 2, prices: {'1146': '100.000đ', '1505': '220.000đ'}}],
    ['stocks:current', {version: 1, updatedAt: '2026-12-20T01:00:00.000Z', count: 2, bdStocks: {'1146': 0, '1505': 5}}],
  ]);
  const {env} = makeEnv(st);
  const {token} = await (await sellerPost(env, '/seller/login', {username: 'antinpharma', password: 'SuperSecretPassword123'})).json();

  // 1. Saving custom product BEFORE webhook configured succeeds on web and marks sheetSync pending (never fails save!)
  const pendingSave = await (await sellerPost(env, '/seller/product/save', {
    productId: '2001870', mode: 'custom', name: 'Ameflu Day Time OPV (H/120v)', brand: 'OPV',
    category: 'Thuốc không kê đơn', price: 104800, availability: 'in_stock', visible: true,
    warehouses: {dn: 'in_stock', bd: 'out_of_stock'},
  }, token)).json();
  assert.equal(pendingSave.ok, true);
  assert.equal(pendingSave.item.sheetSync.status, 'pending');
  assert.equal(pendingSave.sheetSyncResult.configured, false);

  // Verify public overlay exposes manual warehouse states but NEVER exposes sheetSync/bdStockOverride/price
  const overlayJson = await (await worker.fetch(new Request('https://worker.test/catalog/overlay', {
    method: 'GET', headers: {Origin: 'https://antinpharma.vn'},
  }), env)).json();
  assert.deepEqual(overlayJson.items['2001870'].warehouses, {dn: 'in_stock', bd: 'out_of_stock'});
  assert.equal(overlayJson.items['2001870'].sheetSync, undefined);
  assert.equal(overlayJson.items['2001870'].price, undefined);

  // 2. Mock Apps Script Web App webhook and configure it via /seller/sheet-sync/config
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const sUrl = String(url);
    if (sUrl === 'https://catalogue.test/catalogue.js') {
      return new Response('window.ANTIN_PRODUCTS = ' + JSON.stringify(baseCatalogue) + ';');
    }
    if (sUrl.startsWith('https://script.google.com/macros/s/')) {
      const payload = JSON.parse(init.body);
      calls.push(payload);
      if (payload.action === 'ping') {
        return Response.json({ok: true, dataSanRows: 808, backupRows: 874, message: 'OK'});
      }
      if (payload.action === 'upsert') {
        return Response.json({
          ok: true,
          results: payload.items.map((it, i) => ({
            productId: it.productId, dataSanAction: 'appended', dataSanRow: 809 + i,
            backupAction: 'appended', backupRow: 875 + i,
          })),
        });
      }
    }
    return new Response('not found', {status: 404});
  });

  const cfgRes = await (await sellerPost(env, '/seller/sheet-sync/config', {
    action: 'save',
    webhookUrl: 'https://script.google.com/macros/s/AKfycbx1234567890abcdefghij/exec',
    webhookSecret: '0123456789abcdef0123456789abcdef',
    autoSyncCustom: true,
    test: true,
  }, token)).json();
  assert.equal(cfgRes.ok, true);
  assert.equal(cfgRes.config.configured, true);
  assert.equal(cfgRes.config.lastTestOk, true);

  // 3. Push pending custom product via /seller/sheet-sync/push {allCustom: true}
  const pushCustom = await (await sellerPost(env, '/seller/sheet-sync/push', {allCustom: true}, token)).json();
  assert.equal(pushCustom.ok, true);
  assert.equal(pushCustom.syncedCount, 1);
  assert.equal(pushCustom.items[0].sheetSync.status, 'synced');
  assert.equal(pushCustom.items[0].sheetSync.dataSanRow, 809);
  assert.equal(pushCustom.items[0].sheetSync.backupRow, 875);

  // 4. Overriding an existing Sheet product's price with syncToSheet=true writes to Data san, tracks priceSyncedAt & sheetPriceAtEdit, and NEVER mutates DO bdStocks!
  const overSave = await (await sellerPost(env, '/seller/product/save', {
    productId: '1505', mode: 'override', name: 'Nexium Mups 40mg (Chỉnh tay)', priceMode: 'manual',
    price: 245000, syncToSheet: true,
  }, token)).json();
  assert.equal(overSave.ok, true);
  assert.equal(overSave.item.sheetSync.status, 'synced');
  assert.equal(overSave.item.sheetPriceAtEdit, '220.000đ');
  assert.ok(overSave.item.priceSyncedAt);
  const upsertCall = calls.at(-1);
  assert.equal(upsertCall.action, 'upsert');
  assert.equal(upsertCall.items[0].productId, '1505');
  assert.equal(upsertCall.items[0].priceThousands, 245);
  assert.equal(upsertCall.items[0].priceVnd, 245000);
  assert.equal(upsertCall.items[0].bdStock, 5);
  assert.equal(st.data.get('stocks:current').bdStocks['1505'], 5);

  // 5. Manual bulk stock override is rejected (400), while bulk use_drive_price cleanly restores Drive Daily pricing!
  const badStockBulk = await sellerPost(env, '/seller/product/bulk', {action: 'set_status', productIds: ['1505'], status: 'in_stock'}, token);
  assert.equal(badStockBulk.status, 400);
  const revertPrice = await (await sellerPost(env, '/seller/product/bulk', {action: 'use_drive_price', productIds: ['1505']}, token)).json();
  assert.equal(revertPrice.ok, true);
  assert.equal(revertPrice.items[0].priceMode, 'auto');
  assert.equal(revertPrice.items[0].price, '');
});

test('pharma brand banners save with validation and expose only active banners via public overlay', async () => {
  const st = makeStorage();
  const {env} = makeEnv(st);

  // Requires admin auth
  assert.equal((await sellerPost(env, '/seller/banners/save', {banners: []})).status, 401);

  const {token} = await (await sellerPost(env, '/seller/login', {username: 'antinpharma', password: 'SuperSecretPassword123'})).json();

  // Reject unsafe javascript: URL
  const badUrl = await sellerPost(env, '/seller/banners/save', {
    banners: [{title: 'Bad link', linkType: 'url', linkValue: 'javascript:alert(1)'}],
  }, token);
  assert.equal(badUrl.status, 400);

  // Reject invalid intervalSec (< 2 or > 30)
  const badSec = await sellerPost(env, '/seller/banners/save', {
    banners: [{title: 'Valid banner', linkType: 'brand', linkValue: 'Domesco'}],
    intervalSec: 1,
  }, token);
  assert.equal(badSec.status, 400);

  // Save 1 active banner (with /media/ image) + 1 inactive banner + custom 4s rotation interval
  const saveRes = await sellerPost(env, '/seller/banners/save', {
    intervalSec: 4,
    banners: [
      {
        id: 'domesco-q4',
        active: true,
        badge: 'ĐỐI TÁC CHÍNH HÃNG',
        brand: 'Domesco',
        title: 'Danh mục Domesco chuẩn GMP-WHO',
        subtitle: '96 sản phẩm phân phối chính hãng tại An Tín Pharma',
        ctaText: 'Xem sản phẩm Domesco',
        linkType: 'brand',
        linkValue: 'Domesco',
        theme: 'teal',
        image: '/media/abcdef0123456789abcdef01.webp',
      },
      {
        id: 'paused-banner',
        active: false,
        brand: 'DHG Pharma',
        title: 'Chiến dịch tạm ẩn',
        linkType: 'brand',
        linkValue: 'DHG Pharma',
      },
    ],
  }, token);
  assert.equal(saveRes.status, 200);
  const saved = await saveRes.json();
  assert.equal(saved.ok, true);
  assert.equal(saved.banners.length, 2);
  assert.equal(saved.bannersIntervalSec, 4);

  // Bootstrap returns all banners (active + paused) + intervalSec for Seller Center
  const boot = await (await sellerPost(env, '/seller/bootstrap', {includeCatalogue: false}, token)).json();
  assert.equal(boot.banners.length, 2);
  assert.equal(boot.bannersIntervalSec, 4);

  // Public overlay returns ONLY active banners with resolved workerOrigin image URL + intervalSec
  const overlayRes = await worker.fetch(new Request('https://worker.test/catalog/overlay', {
    method: 'GET',
    headers: {Origin: 'https://antinpharma.vn'},
  }), env);
  assert.equal(overlayRes.status, 200);
  const overlayEtag = overlayRes.headers.get('ETag');
  assert.match(overlayEtag || '', /^"ov-\d+-/);
  const overlay = await overlayRes.json();
  assert.equal(overlay.ok, true);
  assert.equal(overlay.banners.length, 1);
  assert.equal(overlay.bannersIntervalSec, 4);
  assert.equal(overlay.banners[0].id, 'domesco-q4');
  assert.equal(overlay.banners[0].image, 'https://worker.test/media/abcdef0123456789abcdef01.webp');

  // If-None-Match returns 304 Not Modified and HEAD returns 200 with empty body
  const notMod = await worker.fetch(new Request('https://worker.test/catalog/overlay', {
    method: 'GET',
    headers: {'If-None-Match': overlayEtag},
  }), env);
  assert.equal(notMod.status, 304);
  assert.equal(await notMod.text(), '');

  const headRes = await worker.fetch(new Request('https://worker.test/catalog/overlay', {method: 'HEAD'}), env);
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get('ETag'), overlayEtag);
  assert.equal(await headRes.text(), '');

  // Pool import tracks seller:pool:count so /seller/bootstrap avoids scanning seller:pool:*
  await sellerPost(env, '/seller/pool/import', {
    replace: true,
    items: [{productId: '5001', name: 'Pool Item', brand: 'Test'}],
  }, token);
  let poolListCalls = 0;
  const origList = st.storage.list;
  st.storage.list = async opts => {
    if (opts?.prefix === 'seller:pool:') poolListCalls++;
    return origList(opts);
  };
  const bootFast = await (await sellerPost(env, '/seller/bootstrap', {includeCatalogue: false}, token)).json();
  assert.equal(bootFast.poolCount, 1);
  assert.equal(poolListCalls, 0, '/seller/bootstrap should use seller:pool:count instead of listing all pool items');
});

test('POST /admin/misa ingests authenticated MISA data without public sheet ID; seller auth hardens username, cookie mode, and password rate limit', async () => {
  const st = makeStorage();
  const {env} = makeEnv(st, {MISA_SHEET_ID: ''});

  // 1. /admin/misa enforces PRICE_SYNC_KEY strictly
  const unauthMisa = await worker.fetch(new Request('https://api.antinpharma.vn/admin/misa', {
    method: 'POST',
    headers: {Authorization: 'Bearer wrong'},
    body: JSON.stringify({summaryRows: [['Mã hàng', 'Tên hàng'], ['1146', 'Test']]}),
  }), env);
  assert.equal(unauthMisa.status, 403);

  const okMisa = await worker.fetch(new Request('https://api.antinpharma.vn/admin/misa', {
    method: 'POST',
    headers: {Authorization: 'Bearer sync-secret'},
    body: JSON.stringify({
      summaryRows: [
        ['Mã hàng', 'Tên hàng', 'ĐVT', 'SL tồn (API)', 'Đơn giá vốn tồn (API)', 'Đơn giá bán gần nhất'],
        ['7361', 'Cefuroxim 500mg', 'Hộp', '1.250', '230.000', '245.000'],
      ],
      detailRows: [
        ['Mã hàng', 'Kho', 'SL tồn', 'Cập nhật lúc'],
        ['7361', 'Kho Đà Nẵng', '1.250', '20/12/2026 21:00'],
      ],
    }),
  }), env);
  assert.equal(okMisa.status, 200);
  const misaReceipt = await okMisa.json();
  assert.equal(misaReceipt.total, 1);
  assert.equal(misaReceipt.inStockCount, 1);

  // 2. Hardcoded alias 'admin' is rejected when SELLER_ADMIN_USER is 'antinpharma'
  const badUser = await sellerPost(env, '/seller/login', {username: 'admin', password: 'SuperSecretPassword123'});
  assert.equal(badUser.status, 401);

  // 3. Cookie mode login sets __Host-antin_seller HttpOnly cookie and strips token from JSON
  const loginRes = await sellerPost(env, '/seller/login', {
    username: 'antinpharma',
    password: 'SuperSecretPassword123',
    authMode: 'cookie',
  });
  assert.equal(loginRes.status, 200);
  const cookieHeader = loginRes.headers.get('Set-Cookie') || '';
  assert.match(cookieHeader, /__Host-antin_seller=[a-f0-9]{64};.*HttpOnly;.*Secure;.*SameSite=Lax/);
  const loginData = await loginRes.json();
  assert.equal(loginData.token, undefined);
  assert.equal(loginData.authMode, 'cookie');

  const cookiePair = cookieHeader.split(';')[0];
  // 4. Seller reads authenticated MISA snapshot via Cookie without MISA_SHEET_ID
  const misaRes = await worker.fetch(new Request('https://api.antinpharma.vn/seller/misa', {
    method: 'POST',
    headers: {Origin: 'https://sellercenter.antinpharma.vn', 'Content-Type': 'application/json', Cookie: cookiePair},
    body: JSON.stringify({refresh: true}),
  }), env);
  assert.equal(misaRes.status, 200);
  const misaBody = await misaRes.json();
  assert.equal(misaBody.authenticatedSync, true);
  assert.equal(misaBody.items[0].code, '7361');
  assert.equal(misaBody.items[0].stock, 1250);

  // 5. /seller/password enforces 429 rate limit after 5 failed attempts
  for (let i = 0; i < 5; i++) {
    const r = await worker.fetch(new Request('https://api.antinpharma.vn/seller/password', {
      method: 'POST',
      headers: {Origin: 'https://sellercenter.antinpharma.vn', 'Content-Type': 'application/json', Cookie: cookiePair},
      body: JSON.stringify({currentPassword: 'wrong', newPassword: 'NewStrongPassword999'}),
    }), env);
    assert.equal(r.status, 403);
  }
  const rateLimitedPwd = await worker.fetch(new Request('https://api.antinpharma.vn/seller/password', {
    method: 'POST',
    headers: {Origin: 'https://sellercenter.antinpharma.vn', 'Content-Type': 'application/json', Cookie: cookiePair},
    body: JSON.stringify({currentPassword: 'SuperSecretPassword123', newPassword: 'NewStrongPassword999'}),
  }), env);
  assert.equal(rateLimitedPwd.status, 429);
});

test('computeAffiliateReport enforces 100k first-order bonus, 0.1% GMV (20M cap), and 6-month window', () => {
  const config = {
    referCode: 'AT9X2K4M7P',
    active: true,
    firstOrderBonus: 100000,
    revenueRate: 0.001,
    monthlyRevenueCap: 20000000,
    windowMonths: 6,
  };
  const now = Date.parse('2027-07-10T05:00:00.000Z'); // Vietnam month 2027-07

  // Empty report
  const empty = computeAffiliateReport({config, customers: [], orders: [], now});
  assert.equal(empty.kpis.monthLabel, '07/2027');
  assert.equal(empty.kpis.totalCustomers, 0);
  assert.equal(empty.kpis.rewardThisMonth, 0);
  assert.equal(empty.monthlyRewards.length, 0);
  assert.equal(
    empty.referralLink,
    'https://antinpharma.vn/?referCode=AT9X2K4M7P&utm_source=seller_center&utm_medium=referral_link&utm_campaign=seller_affiliate&utm_term=202707'
  );

  const customers = [
    {
      id: 'c-old',
      phone: '0901111111',
      referral: {referCode: 'AT9X2K4M7P', registeredAt: '2027-01-05T03:00:00.000Z'},
      profile: {name: 'Chủ cũ', province: 'TP. Đà Nẵng', business: {businessName: 'Nhà thuốc Cũ', province: 'Thành phố Đà Nẵng'}},
    },
    {
      id: 'c-new',
      phone: '0902222222',
      referral: {referCode: 'AT9X2K4M7P', registeredAt: '2027-07-02T03:00:00.000Z'},
      profile: {name: 'Chủ mới', province: 'TP. HCM', business: {businessName: 'Quầy thuốc Mới', province: 'TP. Hồ Chí Minh'}},
    },
    {
      id: 'c-pending',
      phone: '0903333333',
      referral: {referCode: 'AT9X2K4M7P', registeredAt: '2027-07-05T03:00:00.000Z'},
      profile: {name: 'Chờ đơn', province: 'Hà Nội'},
    },
    {
      id: 'c-unrelated',
      phone: '0904444444',
      referral: {referCode: 'OTHERCODE'},
      profile: {name: 'Không khớp'},
    },
  ];

  const orders = [
    // c-old completes first order in 2027-01 -> eligible months 2027-01..2027-06
    {
      accountId: 'c-old',
      requestId: 'ord-1',
      fulfillmentStatus: 'completed',
      completedAt: '2027-01-10T04:00:00.000Z',
      items: [{productId: '1', quantity: 10, price: 1000000}], // 10,000,000
      discountVnd: 1000000, // net GMV = 9,000,000 -> rev reward = 9,000
    },
    // c-old order in month 6 (2027-06) -> STILL eligible
    {
      accountId: 'c-old',
      requestId: 'ord-2',
      fulfillmentStatus: 'completed',
      completedAt: '2027-06-15T04:00:00.000Z',
      items: [{productId: '1', quantity: 20, price: 1000000}], // 20,000,000 -> rev reward = 20,000
    },
    // c-old order in month 7 (2027-07) -> OUTSIDE 6-month window, must NOT count!
    {
      accountId: 'c-old',
      requestId: 'ord-3',
      fulfillmentStatus: 'completed',
      completedAt: '2027-07-08T04:00:00.000Z',
      items: [{productId: '1', quantity: 100, price: 1000000}],
    },
    // c-new huge order in 2027-07 -> 25B GMV, 0.1% = 25M -> capped at 20,000,000 + 100,000 first-order bonus!
    {
      accountId: 'c-new',
      requestId: 'ord-4',
      fulfillmentStatus: 'completed',
      completedAt: '2027-07-04T04:00:00.000Z',
      items: [{productId: '1', quantity: 25000, price: 1000000}],
    },
    // c-pending has only non-completed order -> must NOT count
    {
      accountId: 'c-pending',
      requestId: 'ord-5',
      fulfillmentStatus: 'pending',
      createdAt: '2027-07-06T04:00:00.000Z',
      items: [{productId: '1', quantity: 5, price: 1000000}],
    },
  ];

  const report = computeAffiliateReport({config, customers, orders, now});
  assert.equal(report.kpis.totalCustomers, 3);
  assert.equal(report.kpis.newCustomersThisMonth, 2); // c-new + c-pending registered in 2027-07
  assert.equal(report.kpis.gmvThisMonth, 25000000000);
  assert.equal(report.kpis.firstOrderRewardThisMonth, 100000);
  assert.equal(report.kpis.revenueRewardThisMonth, 20000000); // capped at 20M!
  assert.equal(report.kpis.rewardThisMonth, 20100000);
  // All-time = Jan (100k + 9k) + Jun (20k) + Jul (100k + 20M) = 20,229,000
  assert.equal(report.kpis.totalRewardAllTime, 20229000);

  const oldRow = report.customers.find(c => c.id === 'c-old');
  assert.equal(oldRow.status, 'expired');
  assert.equal(oldRow.statusLabel, 'Hết hạn 6 tháng');
  assert.equal(oldRow.gmv, 29000000);
  assert.equal(oldRow.totalReward, 129000);

  const newRow = report.customers.find(c => c.id === 'c-new');
  assert.equal(newRow.status, 'active');
  assert.equal(newRow.statusLabel, 'Đang tính thưởng');
  assert.equal(newRow.totalReward, 20100000);

  const pendRow = report.customers.find(c => c.id === 'c-pending');
  assert.equal(pendRow.status, 'pending_first_order');
  assert.equal(pendRow.statusLabel, 'Chờ đơn đầu');
  assert.equal(pendRow.totalReward, 0);
  assert.deepEqual(pendRow.byMonth, {});

  // Per-month customer breakdown matches exact monthly totals
  assert.deepEqual(oldRow.byMonth['2027-01'], {
    orders: 1,
    gmv: 9000000,
    firstOrderReward: 100000,
    revenueReward: 9000,
    totalReward: 109000,
  });
  assert.deepEqual(oldRow.byMonth['2027-06'], {
    orders: 1,
    gmv: 20000000,
    firstOrderReward: 0,
    revenueReward: 20000,
    totalReward: 20000,
  });
  assert.equal(oldRow.byMonth['2027-07'], undefined);

  // Exact 1đ largest-remainder reconciliation when 3 equal customers hit the 20,000,000đ monthly cap
  const capCusts = ['a', 'b', 'c'].map(id => ({
    id,
    phone: '090000000' + id,
    referral: {referCode: 'AT9X2K4M7P', registeredAt: '2027-07-01T00:00:00.000Z'},
    profile: {name: 'KH ' + id},
  }));
  const capOrders = ['a', 'b', 'c'].map(id => ({
    accountId: id,
    requestId: 'cap-' + id,
    fulfillmentStatus: 'completed',
    completedAt: '2027-07-05T00:00:00.000Z',
    items: [{productId: '1', quantity: 10000, price: 1000000}], // 10B each -> 30B total -> 20M cap / 3
  }));
  const capReport = computeAffiliateReport({config, customers: capCusts, orders: capOrders, now});
  assert.equal(capReport.kpis.revenueRewardThisMonth, 20000000);
  const sumCustRev = capReport.customers.reduce((s, c) => s + c.revenueReward, 0);
  const sumCustTotal = capReport.customers.reduce((s, c) => s + c.totalReward, 0);
  assert.equal(sumCustRev, 20000000);
  assert.equal(sumCustTotal, capReport.kpis.totalRewardAllTime);
});

test('/seller/affiliate persists referCode and /seller/order/status triggers completed-order rewards', async () => {
  const stateObj = makeStorage([
    ['history:cust-ref:9999999999000:ord-aff-1', {
      requestId: 'ord-aff-1',
      createdAt: '2027-01-02T05:00:00.000Z',
      status: 'sent',
      items: [{productId: '1146', name: 'Klenzit-C', quantity: 10, price: 200000}],
    }],
  ]);
  const mockCustomers = [];
  const {env} = makeEnv(stateObj, {
    CATALOGUE_URL: 'https://antinpharma.vn/catalogue.js',
    ACCOUNTS: {
      idFromName: () => 'accounts',
      get: () => ({
        fetch: async () => Response.json({ok: true, customers: mockCustomers}),
      }),
    },
  });

  const loginRes = await sellerPost(env, '/seller/login', {username: 'antinpharma', password: 'SuperSecretPassword123'});
  const {token} = await loginRes.json();

  // First call auto-generates persistent referCode
  const aff1Res = await sellerPost(env, '/seller/affiliate', {}, token);
  assert.equal(aff1Res.status, 200);
  const aff1 = await aff1Res.json();
  assert.match(aff1.config.referCode, /^AT[A-Z0-9]{8}$/);
  assert.equal(aff1.kpis.totalCustomers, 0);
  assert.ok(aff1.referralLink.startsWith(`https://antinpharma.vn/?referCode=${aff1.config.referCode}`));

  // Add a referred customer using that exact referCode
  mockCustomers.push({
    id: 'cust-ref',
    phone: '0905123456',
    createdAt: '2027-01-02T04:00:00.000Z',
    referral: {referCode: aff1.config.referCode, registeredAt: '2027-01-02T04:00:00.000Z'},
    profile: {name: 'Dược sĩ Lan', province: 'Thành phố Đà Nẵng', business: {businessName: 'Nhà thuốc Lan Anh', province: 'Thành phố Đà Nẵng'}},
  });

  // Before marking order completed -> pending first order
  const aff2 = await (await sellerPost(env, '/seller/affiliate', {}, token)).json();
  assert.equal(aff2.config.referCode, aff1.config.referCode);
  assert.equal(aff2.kpis.totalCustomers, 1);
  assert.equal(aff2.customers[0].status, 'pending_first_order');
  assert.equal(aff2.kpis.totalRewardAllTime, 0);

  // Reject invalid order fulfillment status
  const badStatus = await sellerPost(env, '/seller/order/status', {
    requestId: 'ord-aff-1',
    accountId: 'cust-ref',
    fulfillmentStatus: 'bogus',
  }, token);
  assert.equal(badStatus.status, 400);

  // Mark order completed -> awards 100,000đ + 0.1% of 2,000,000đ (= 2,000đ) = 102,000đ
  const doneRes = await sellerPost(env, '/seller/order/status', {
    requestId: 'ord-aff-1',
    accountId: 'cust-ref',
    fulfillmentStatus: 'completed',
  }, token);
  assert.equal(doneRes.status, 200);
  const doneData = await doneRes.json();
  assert.equal(doneData.order.fulfillmentStatus, 'completed');
  assert.ok(doneData.order.completedAt);

  const aff3 = await (await sellerPost(env, '/seller/affiliate', {}, token)).json();
  assert.equal(aff3.customers[0].status, 'active');
  assert.equal(aff3.customers[0].gmv, 2000000);
  assert.equal(aff3.customers[0].totalReward, 102000);
  assert.equal(aff3.kpis.totalRewardAllTime, 102000);
  assert.equal(aff3.monthlyRewards.length, 1);
});
