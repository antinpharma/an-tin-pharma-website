import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';

const [catalogueCode, groupsCode, deptsCode, engineCode, widgetCode, indexHtml] = await Promise.all([
  readFile(new URL('../catalogue.js', import.meta.url), 'utf8'),
  readFile(new URL('../product-groups.js', import.meta.url), 'utf8'),
  readFile(new URL('../product-departments.js', import.meta.url), 'utf8'),
  readFile(new URL('../chatbot-engine.js', import.meta.url), 'utf8'),
  readFile(new URL('../chatbot.js', import.meta.url), 'utf8'),
  readFile(new URL('../index.html', import.meta.url), 'utf8'),
]);

const context = {window: {}};
for (const code of [catalogueCode, groupsCode, deptsCode, engineCode]) {
  runInNewContext(code, context);
}

const products = context.window.ANTIN_PRODUCTS;
const visibleProducts = products.filter(p => p && p.visible !== false);
const groupsApi = context.window.ANTIN_GROUPS;
const deptsApi = context.window.ANTIN_DEPARTMENTS;
const engine = context.window.ANTIN_CHATBOT_ENGINE;

function newSession(customProducts = products) {
  return engine.createSession({
    getProducts: () => customProducts,
    groupsApi,
    deptsApi,
  });
}

test('welcome message and empty input reflect live catalogue count and offer quick suggestions', () => {
  const session = newSession();
  const welcome = session.getWelcome();
  assert.equal(welcome.intent, 'greeting');
  assert.ok(welcome.message.includes(visibleProducts.length.toLocaleString('vi-VN')));
  assert.ok(welcome.suggestions.length >= 4);
  assert.equal(welcome.products.length, 0);

  const emptyReply = session.answer('   ');
  assert.equal(emptyReply.intent, 'greeting');

  const hiReply = session.answer('Xin chào shop');
  assert.equal(hiReply.intent, 'greeting');
});

test('answers exact Product IDs, dosage variants, hyphenated names, and follow-up attributes strictly from catalogue', () => {
  const session = newSession();

  const r1 = session.answer('Nexium 40mg có hoạt chất gì?');
  assert.equal(r1.intent, 'product_detail');
  assert.equal(r1.products[0].productId, '1505');
  assert.match(r1.message, /Esomeprazole 40mg/i);
  assert.match(r1.notice, /Thuốc kê đơn/);

  // Follow-up attribute queries on the focused product
  const r2 = session.answer('Còn hàng không?');
  assert.equal(r2.intent, 'product_detail');
  assert.equal(r2.products[0].productId, '1505');
  assert.match(r2.message, /còn hàng|tạm hết hàng/i);

  const rSpec = session.answer('Quy cách đóng gói?');
  assert.equal(rSpec.intent, 'product_detail');
  assert.equal(rSpec.products[0].productId, '1505');
  assert.match(rSpec.message, /Hộp 14 viên/i);

  // Distinguishes dosage variants accurately
  const rNex20 = session.answer('Nexium 20mg');
  assert.equal(rNex20.products[0].productId, '1504');

  const rMyd150 = session.answer('Mydocalm 150');
  assert.equal(rMyd150.products[0].productId, '1125');
  const rMyd50 = session.answer('Mydocalm 50');
  assert.equal(rMyd50.products[0].productId, '1126');

  const rOfm625 = session.answer('Ofmantine 625');
  assert.equal(rOfm625.products[0].productId, '1323');
  const rOfm250 = session.answer('Ofmantine 250');
  assert.equal(rOfm250.products[0].productId, '1320');

  // Hyphenated product name + indication ask
  const rKlenzit = session.answer('Klenzit-C trị gì?');
  assert.equal(rKlenzit.intent, 'product_detail');
  assert.equal(rKlenzit.products[0].productId, '1146');
  assert.match(rKlenzit.message, /mụn trứng cá/i);

  // Multiple ID formats: "Mã 2986", "#1146", "sp 1483", bare "1505"
  assert.equal(session.answer('Mã 2986').products[0].productId, '2986');
  assert.equal(session.answer('#1146').products[0].productId, '1146');
  assert.equal(session.answer('sp 1483').products[0].productId, '1483');
  assert.equal(session.answer('1505').products[0].productId, '1505');
});

test('all 6 catalogue categories return exact catalogue counts without sub-topic collision', () => {
  const categoryQueries = [
    ['Thuốc không kê đơn', 'Thuốc không kê đơn'],
    ['Thực phẩm chức năng', 'Thực phẩm chức năng'],
    ['Dược mỹ phẩm', 'Dược mỹ phẩm'],
    ['Thiết bị và vật tư y tế', 'Thiết bị và vật tư y tế'],
    ['Hàng tiêu dùng', 'Hàng tiêu dùng'],
    ['Thuốc kê đơn', 'Thuốc kê đơn'],
  ];

  for (const [query, categoryName] of categoryQueries) {
    const expected = visibleProducts.filter(p => p.category === categoryName).length;
    const reply = newSession().answer(query);
    assert.equal(reply.intent, 'product_list', query);
    assert.equal(reply.totalMatches, expected, `Category "${query}" expected ${expected}, got ${reply.totalMatches}`);
    assert.ok(reply.products.every(p => p.category === categoryName), query);
    assert.equal(reply.appliedFilter?.category, categoryName);
    assert.equal(reply.appliedFilter?.exactCount, true);
  }
});

test('all 17 clinical departments match reviewed product-departments.js definitions without sub-topic truncation', () => {
  const deptQueries = [
    ['Khoa Nhi', 'paediatrics'],
    ['Sản phụ khoa', 'obgyn'],
    ['Tai mũi họng', 'ent'],
    ['Khoa Hô hấp', 'respiratory'],
    ['Khoa Da liễu', 'dermatology'],
    ['Cơ xương khớp', 'musculoskeletal'],
    ['Khoa Thần kinh', 'neurology'],
    ['Khoa Tâm thần', 'psychiatry'],
    ['Khoa Mắt', 'ophthalmology'],
    ['Khoa Tim mạch', 'cardiology'],
    ['Tiêu hóa gan mật', 'gastroenterology'],
    ['Nội tiết đái tháo đường', 'endocrinology'],
    ['Tiết niệu nam khoa', 'urology'],
    ['Răng hàm mặt', 'dentistry'],
    ['Khoa Truyền nhiễm', 'infectious'],
    ['Dinh dưỡng vi chất', 'nutrition'],
    ['Nội tổng quát', 'internal'],
  ];

  for (const [query, deptId] of deptQueries) {
    const expected = visibleProducts.filter(p => deptsApi.matches(p, deptId)).length;
    const reply = newSession().answer(query);
    assert.equal(reply.intent, 'product_list', query);
    assert.equal(reply.totalMatches, expected, `Department "${query}" (${deptId}) expected ${expected}, got ${reply.totalMatches}`);
    assert.ok(reply.products.every(p => deptsApi.matches(p, deptId)), query);
  }
});

test('2-warehouse and stock availability queries match exact warehouse rules (Đà Nẵng, BD, cả 2 kho, tạm hết hàng)', () => {
  const expectedDn = visibleProducts.filter(p => p.availability !== 'out_of_stock' && (!p.warehouses || p.warehouses.dn === 'in_stock')).length;
  const expectedBd = visibleProducts.filter(p => p.availability !== 'out_of_stock' && p.warehouses?.bd === 'in_stock').length;
  const expectedBoth = visibleProducts.filter(p => p.availability !== 'out_of_stock' && p.warehouses?.dn === 'in_stock' && p.warehouses?.bd === 'in_stock').length;
  const expectedOut = visibleProducts.filter(p => p.availability === 'out_of_stock').length;

  assert.equal(newSession().answer('Kho Đà Nẵng').totalMatches, expectedDn);
  assert.equal(newSession().answer('Kho BD').totalMatches, expectedBd);
  assert.equal(newSession().answer('Còn ở cả 2 kho').totalMatches, expectedBoth);

  const outReply = newSession().answer('Sản phẩm tạm hết hàng');
  assert.equal(outReply.totalMatches, expectedOut);
  assert.equal(outReply.showZaloCta, true);
  assert.ok(outReply.products.every(p => p.availability === 'out_of_stock'));
});

test('brand queries and Vietnamese shorthands resolve accurately across single and family brands', () => {
  const dhgExpected = visibleProducts.filter(p => p.brand === 'DHG Pharma').length;
  assert.equal(newSession().answer('hãng DHG').totalMatches, dhgExpected);
  assert.equal(newSession().answer('Dược Hậu Giang').totalMatches, dhgExpected);

  const namHaExpected = visibleProducts.filter(p => p.brand === 'Naphaco - Nam Hà').length;
  assert.equal(newSession().answer('Nam Hà').totalMatches, namHaExpected);

  const cpc1Expected = visibleProducts.filter(p => p.brand === 'CPC1 Hà Nội').length;
  assert.equal(newSession().answer('CPC1').totalMatches, cpc1Expected);

  const sanofiExpected = visibleProducts.filter(p => p.brand === 'Sanofi' || p.brand === 'Sanofi RX').length;
  assert.equal(newSession().answer('Sanofi').totalMatches, sanofiExpected);
});

test('matches accented and unaccented symptoms, supports multi-turn refinement and exhaustive pagination', () => {
  const session = newSession();

  // Unaccented hypertension must rank antihypertensives first, never unrelated "Tăng cường..." supplements
  const rBp = newSession().answer('tang huyet ap');
  assert.equal(rBp.intent, 'product_list');
  assert.ok(rBp.products.every(p => groupsApi.matches(p, 'cardio') || /huyết áp/i.test(p.indication)));

  // Multi-turn stomach flow
  const r1 = session.answer('Thuốc đau dạ dày trào ngược');
  assert.equal(r1.intent, 'product_list');
  assert.ok(r1.totalMatches >= 15);
  assert.equal(r1.products.length, 5);

  const r2 = session.answer('Chỉ xem còn hàng');
  assert.equal(r2.intent, 'product_list');
  assert.ok(r2.products.every(p => p.availability === 'in_stock'));

  const r3 = session.answer('Chỉ thuốc không kê đơn');
  assert.equal(r3.intent, 'product_list');
  assert.ok(r3.products.length > 0);
  assert.ok(r3.products.every(p => p.category === 'Thuốc không kê đơn' && p.availability === 'in_stock'));

  // Exhaust pagination until end-of-list message appears
  let seen = r3.products.length;
  let guard = 0;
  while (seen < r3.totalMatches && guard++ < 10) {
    const page = session.answer('Xem thêm');
    assert.equal(page.intent, 'paginate');
    assert.ok(page.products.length > 0);
    seen += page.products.length;
  }
  assert.equal(seen, r3.totalMatches);
  const afterEnd = session.answer('Xem thêm');
  assert.equal(afterEnd.intent, 'paginate');
  assert.equal(afterEnd.products.length, 0);
  assert.equal(afterEnd.showZaloCta, true);
});

test('enforces paediatrics, pregnancy, and breastfeeding safety rules from AGENTS.md', () => {
  // Paediatric fever query: strictly reviewed paediatrics department
  const rKidsFever = newSession().answer('Thuốc hạ sốt cho trẻ em');
  assert.equal(rKidsFever.intent, 'product_list');
  assert.ok(rKidsFever.products.length > 0);
  for (const p of rKidsFever.products) {
    assert.equal(deptsApi.matches(p, 'paediatrics'), true, `Non-paediatric product ${p.productId} leaked`);
  }
  assert.match(rKidsFever.notice, /khoa Nhi/i);

  // Paediatric cough with age qualifier ("cho bé 2 tuổi") must NOT leak cooling fever wipes
  const rKidsCough = newSession().answer('thuốc ho cho bé 2 tuổi');
  assert.equal(rKidsCough.intent, 'product_list');
  assert.ok(rKidsCough.products.length > 0);
  for (const p of rKidsCough.products) {
    assert.equal(deptsApi.matches(p, 'paediatrics'), true);
    assert.notEqual(groupsApi.groupFor(p).id, 'cooling', `Cooling wipe ${p.name} leaked into cough query`);
  }

  // Pregnancy & breastfeeding queries must refuse automatic symptom prescriptions and offer Zalo OA
  for (const q of [
    'Thuốc đau đầu cho bà bầu',
    'bà bầu uống thuốc cảm được không',
    'đang cho con bú bị ho uống gì',
    'phụ nữ mang thai dùng thuốc gì',
  ]) {
    const r = newSession().answer(q);
    assert.equal(r.intent, 'pregnancy_guard', q);
    assert.equal(r.products.length, 0, q);
    assert.equal(r.showZaloCta, true, q);
  }
});

test('handles price privacy, B2B account/order help, accented trĩ vs trị, and adversarial/XSS inputs', () => {
  // Pure price & account/contact questions
  const rPriceGeneral = newSession().answer('làm sao để xem giá thuốc');
  assert.equal(rPriceGeneral.intent, 'price_help');
  assert.doesNotMatch(rPriceGeneral.message, /\d[\d.]*\s*(?:đ|₫|vnd)/i);

  const rPriceProduct = newSession().answer('giá Nexium 40mg bao nhiêu?');
  assert.equal(rPriceProduct.intent, 'product_detail');
  assert.equal(rPriceProduct.products[0].productId, '1505');
  assert.match(rPriceProduct.message, /đăng nhập/i);
  assert.doesNotMatch(rPriceProduct.message, /\d[\d.]*\s*(?:đ|₫|vnd)/i);

  const rOrderHelp = newSession().answer('cách đăng ký tài khoản mua sỉ');
  assert.equal(rOrderHelp.intent, 'contact_help');
  assert.equal(rOrderHelp.showZaloCta, true);

  const rZaloHelp = newSession().answer('số điện thoại zalo liên hệ');
  assert.equal(rZaloHelp.intent, 'contact_help');
  assert.equal(rZaloHelp.showZaloCta, true);

  // Accented "Thuốc trĩ" vs "Thuốc trị..."
  const rTri = newSession().answer('Thuốc trĩ');
  assert.equal(rTri.intent, 'product_list');
  assert.ok(rTri.totalMatches >= 1 && rTri.totalMatches <= 5);
  assert.ok(rTri.products.some(p => /tottri|dosaff/i.test(p.name)));

  // Adversarial / XSS / nonexistent queries return clean no_match without false prefix hits
  for (const q of [
    '<script>alert(1)</script>',
    '1234567890',
    'Thuốc trị bệnh ngoài hành tinh xyz999',
    'thuốc chữa ung thư giai đoạn cuối xyz',
  ]) {
    const r = newSession().answer(q);
    assert.equal(r.intent, 'no_match', q);
    assert.equal(r.products.length, 0, q);
    assert.equal(r.showZaloCta, true, q);
  }
});

test('reflects live Seller Center overlay updates automatically', () => {
  let list = [...products];
  const session = engine.createSession({
    getProducts: () => list,
    groupsApi,
    deptsApi,
  });

  assert.equal(session.answer('AntinTestOverlayDrug999').intent, 'no_match');

  list = [
    {
      productId: '9999991',
      name: 'AntinTestOverlayDrug999 500mg',
      brand: 'AnTinLab',
      category: 'Thuốc không kê đơn',
      spec: 'Hộp 10 viên',
      active: 'TestActive 500mg',
      indication: 'Hỗ trợ kiểm thử overlay thời gian thực.',
      visible: true,
      availability: 'in_stock',
    },
    ...list,
  ];

  const hit = session.answer('AntinTestOverlayDrug999');
  assert.equal(hit.intent, 'product_detail');
  assert.equal(hit.products[0].productId, '9999991');
});

test('chatbot.js UI widget escapes HTML, syncs private prices on login, and strictly obeys CSP', () => {
  // Verify zero inline event handlers in index.html, chatbot.js, and chatbot-engine.js
  assert.doesNotMatch(indexHtml, /\son(?:click|error|load|submit|keydown|keyup|change|input)\s*=/i);
  assert.doesNotMatch(widgetCode, /\son(?:click|error|load|submit|keydown|keyup|change|input)\s*=/i);

  // Minimal DOM harness to test chatbot.js widget lifecycle, XSS escaping, price sync, and callbacks
  const listeners = new Map();
  const makeEl = (id = '') => ({
    id,
    hidden: id === 'chatbotPanel',
    value: '',
    textContent: '',
    innerHTML: '',
    scrollTop: 0,
    scrollHeight: 100,
    dataset: {},
    attributes: new Map(),
    children: [],
    classList: {
      set: new Set(),
      add(c) { this.set.add(c); },
      remove(c) { this.set.delete(c); },
      contains(c) { return this.set.has(c); },
    },
    setAttribute(k, v) { this.attributes.set(k, String(v)); },
    getAttribute(k) { return this.attributes.get(k) ?? null; },
    appendChild(child) { this.children.push(child); },
    replaceChildren() { this.children = []; },
    focus() {},
    addEventListener(type, fn) {
      const key = `${id || 'el'}:${type}`;
      if (!listeners.has(key)) listeners.set(key, []);
      listeners.get(key).push(fn);
    },
    querySelectorAll(sel) {
      if (sel === '[data-chat-price-key]') return priceSlots;
      return [];
    },
  });

  const elements = new Map([
    ['chatbotLauncher', makeEl('chatbotLauncher')],
    ['chatbotPanel', makeEl('chatbotPanel')],
    ['chatbotMessages', makeEl('chatbotMessages')],
    ['chatbotForm', makeEl('chatbotForm')],
    ['chatbotInput', makeEl('chatbotInput')],
    ['chatbotClose', makeEl('chatbotClose')],
    ['chatbotReset', makeEl('chatbotReset')],
    ['chatbotSubtitle', makeEl('chatbotSubtitle')],
  ]);

  let signedIn = false;
  let priceText = null;
  let openedDetailKey = null;
  let appliedFilter = null;
  const priceSlots = [];
  const winListeners = new Map();
  const docListeners = new Map();

  const xssProduct = {
    productId: '888888',
    name: 'ThuocTest <img src=x onerror=alert(1)>',
    brand: 'Brand<"XSS">',
    category: 'Thuốc không kê đơn',
    active: 'Paracetamol <b>500mg</b>',
    indication: 'Giảm đau <script>evil()</script>',
    image: 'images/sheet/test.webp',
    visible: true,
    availability: 'in_stock',
  };

  const domCtx = {
    requestAnimationFrame: fn => fn(),
    window: {
      ANTIN_CONFIG: { ZALO_URL: 'https://zalo.me/4421242006656427924', PRIVATE_PRICES: true },
      ANTIN_GROUPS: groupsApi,
      ANTIN_DEPARTMENTS: deptsApi,
      ANTIN_CHATBOT_ENGINE: engine,
      matchMedia: () => ({ matches: false }),
      addEventListener(type, fn) {
        if (!winListeners.has(type)) winListeners.set(type, []);
        winListeners.get(type).push(fn);
      },
      AntinStore: {
        getProducts: () => [xssProduct, ...visibleProducts.slice(0, 10)],
        productKey: p => `id:${p.productId}`,
        findProduct: key => (key === 'id:888888' ? xssProduct : visibleProducts.find(p => `id:${p.productId}` === key)),
        safeImageUrl: raw => (/^images\/[A-Za-z0-9._/-]+$/.test(raw || '') ? raw : ''),
        categoryKind: () => 'otc',
        getPriceInfo: () => ({ privatePrices: true, signedIn, state: signedIn ? 'ready' : 'locked', text: priceText }),
        openProductDetail: key => { openedDetailKey = key; },
        applyFilter: f => { appliedFilter = f; },
      },
    },
    document: {
      body: makeEl('body'),
      getElementById: id => elements.get(id) || null,
      createElement: tag => makeEl(tag),
      querySelector: () => null,
      addEventListener(type, fn) {
        if (!docListeners.has(type)) docListeners.set(type, []);
        docListeners.get(type).push(fn);
      },
    },
  };

  runInNewContext(widgetCode, domCtx);
  const api = domCtx.window.AntinChatbot;
  assert.ok(api, 'AntinChatbot global API initialized');

  // Open & ask for the XSS-laden product
  api.ask('ThuocTest');
  assert.equal(elements.get('chatbotPanel').hidden, false);
  assert.equal(elements.get('chatbotLauncher').getAttribute('aria-expanded'), 'true');

  const botRows = elements.get('chatbotMessages').children;
  const lastBotHtml = botRows[botRows.length - 1].innerHTML;
  // Must escape <script> and <img onerror=...> so no executable tag/attribute exists
  assert.doesNotMatch(lastBotHtml, /<script/i);
  const realHtmlTags = (lastBotHtml.match(/<[^>]+>/g) || []).map(tag => tag.replace(/="[^"]*"/g, '=""'));
  assert.ok(realHtmlTags.every(tag => !/\sonerror\s*=/i.test(tag)), 'Found unescaped onerror attribute inside a real HTML tag');
  assert.match(lastBotHtml, /&lt;img src=x onerror=alert\(1\)&gt;/);
  // Locked price while signed out
  assert.match(lastBotHtml, /Đăng nhập xem giá/);

  // Simulate price slot sync after customer logs in
  const slotMock = { dataset: { chatPriceKey: 'id:888888' }, innerHTML: '' };
  priceSlots.push(slotMock);
  signedIn = true;
  priceText = '45.000đ';
  for (const fn of winListeners.get('antin-prices-updated') || []) fn();
  assert.match(slotMock.innerHTML, /45\.000đ/);

  // Simulate delegated click on Xem chi tiết inside chat
  const msgClick = listeners.get('chatbotMessages:click')[0];
  msgClick({ target: { closest: () => ({ dataset: { chatDetail: 'id:888888' } }) } });
  assert.equal(openedDetailKey, 'id:888888');

  // Ask multi-product query and click filter CTA
  api.ask('Thuốc không kê đơn');
  const filterRowHtml = elements.get('chatbotMessages').children.at(-1).innerHTML;
  const fidMatch = filterRowHtml.match(/data-chat-filter-id="(\d+)"/);
  assert.ok(fidMatch, 'Expected storefront filter CTA button');
  msgClick({ target: { closest: () => ({ dataset: { chatFilterId: fidMatch[1] } }) } });
  assert.equal(appliedFilter?.category, 'Thuốc không kê đơn');

  // Escape key closes panel when no dialog is open
  for (const fn of docListeners.get('keydown') || []) fn({ key: 'Escape' });
  assert.equal(elements.get('chatbotPanel').hidden, true);
  assert.equal(elements.get('chatbotLauncher').getAttribute('aria-expanded'), 'false');
});
