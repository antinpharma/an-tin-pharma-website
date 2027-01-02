import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateRawSync} from 'node:zlib';
import {
  parseCsv, parseXlsx, parseJsonTable, detectHeaderMapping,
  normalizeImportRows, exportProductsToCsv,
  exportCustomersToMisaXlsx, exportOrdersToMisaXlsx, suggestMisaCustomerCode,
  exportAffiliateToXlsx,
} from './spreadsheet.js';

function buildMinimalZip(files) {
  const localChunks = [];
  const cdChunks = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const nameBytes = Buffer.from(name, 'utf8');
    const rawBytes = Buffer.from(content, 'utf8');
    const compBytes = deflateRawSync(rawBytes);

    const local = Buffer.alloc(30 + nameBytes.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt32LE(compBytes.length, 18);
    local.writeUInt32LE(rawBytes.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    nameBytes.copy(local, 30);
    localChunks.push(local, compBytes);

    const cd = Buffer.alloc(46 + nameBytes.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(compBytes.length, 20);
    cd.writeUInt32LE(rawBytes.length, 24);
    cd.writeUInt16LE(nameBytes.length, 28);
    cd.writeUInt32LE(offset, 42);
    nameBytes.copy(cd, 46);
    cdChunks.push(cd);

    offset += local.length + compBytes.length;
  }

  const cdBuf = Buffer.concat(cdChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localChunks, cdBuf, eocd]);
}

test('parses Thuocsi CSV/TSV with Nam Bo / Bac Bo deduplication and stock/status mapping', () => {
  const csv = [
    'ID,Tên sản phẩm - Quy cách,Vùng bán,Giá bán cài đặt,Tồn kho,Trạng thái,Nhà sản xuất',
    '9726,"Gerdogyl nghệ an (h/20v)",Nam Bộ,"18.400 đ","BD: 13.507",Có giới hạn,Nghệ An',
    '9726,"Gerdogyl nghệ an (h/20v)",Bắc Bộ,"18.800 đ","HN: 335",Có giới hạn,Nghệ An',
    '7424,"Calci clorid 0.5g/5ml vidipha (h/100o)",Nam Bộ,"169.700 đ","BD: 0",Tạm hết hàng,Vidipha',
    '8888,"Thuốc ngừng bán mẫu",Nam Bộ,"50.000 đ","BD: 12",Ngưng bán,DHG Pharma',
  ].join('\n');

  const table = parseCsv(csv);
  const mapping = detectHeaderMapping(table.headers);
  assert.equal(mapping.productId, 'ID');
  assert.equal(mapping.name, 'Tên sản phẩm - Quy cách');
  assert.equal(mapping.region, 'Vùng bán');
  assert.equal(mapping.price, 'Giá bán cài đặt');
  assert.equal(mapping.stock, 'Tồn kho');
  assert.equal(mapping.status, 'Trạng thái');

  const {items, filteredOutRegion} = normalizeImportRows(table.rows, mapping, {onlySouthRegion: true});
  assert.equal(filteredOutRegion, 1);
  assert.equal(items.length, 3);

  const gerdogyl = items.find(i => i.productId === '9726');
  assert.equal(gerdogyl.sellPrice, '18.400đ');
  assert.equal(gerdogyl.availability, 'in_stock');
  assert.equal(gerdogyl.visible, true);

  const calci = items.find(i => i.productId === '7424');
  assert.equal(calci.availability, 'out_of_stock');
  assert.equal(calci.visible, true);

  const stopped = items.find(i => i.productId === '8888');
  assert.equal(stopped.visible, false);
});

test('parses deflated Excel .xlsx binary archive including Data san style row-2 headers and shared strings', async () => {
  const sharedStrings = `<?xml version="1.0" encoding="UTF-8"?>
    <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <si><t>Update: 11h 15/12</t></si>
      <si><t>product_id</t></si>
      <si><t>sales_region_code</t></si>
      <si><t>product_name</t></si>
      <si><t>retail_price_value</t></si>
      <si><t>MIENNAM</t></si>
      <si><t>Nexium 20mg Astrazeneca &amp; hộp</t></si>
    </sst>`;
  const sheet1 = `<?xml version="1.0" encoding="UTF-8"?>
    <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <sheetData>
        <row r="1"><c r="A1" t="s"><v>0</v></c></row>
        <row r="2">
          <c r="A2" t="s"><v>1</v></c>
          <c r="B2" t="s"><v>2</v></c>
          <c r="C2" t="s"><v>3</v></c>
          <c r="D2" t="s"><v>4</v></c>
        </row>
        <row r="3">
          <c r="A3"><v>3091</v></c>
          <c r="B3" t="s"><v>5</v></c>
          <c r="C3" t="s"><v>6</v></c>
          <c r="D3"><v>185.5</v></c>
        </row>
      </sheetData>
    </worksheet>`;
  const xlsx = buildMinimalZip({
    'xl/sharedStrings.xml': sharedStrings,
    'xl/worksheets/sheet1.xml': sheet1,
  });

  const table = await parseXlsx(xlsx);
  assert.deepEqual(table.headers, ['product_id', 'sales_region_code', 'product_name', 'retail_price_value']);
  const mapping = detectHeaderMapping(table.headers);
  const {items} = normalizeImportRows(table.rows, mapping, {onlySouthRegion: true, priceMultiplier: 1000});
  assert.equal(items.length, 1);
  assert.equal(items[0].productId, '3091');
  assert.equal(items[0].name, 'Nexium 20mg Astrazeneca & hộp');
  assert.equal(items[0].sellPrice, '185.500đ');
});

test('parses JSON array or wrapped API payload and exports UTF-8 BOM CSV cleanly', () => {
  const json = JSON.stringify({
    data: [{product_id: 2020143, product_name: 'Sữa rửa mặt Cetaphil', brand: 'Cetaphil', price: 25000}],
  });
  const table = parseJsonTable(json);
  const mapping = detectHeaderMapping(table.headers);
  const {items} = normalizeImportRows(table.rows, mapping);
  assert.equal(items[0].productId, '2020143');
  assert.equal(items[0].sellPrice, '25.000đ');

  const csvOut = exportProductsToCsv([{
    productId: '2020143', name: 'Sữa rửa mặt, Cetaphil', brand: 'Cetaphil',
    category: 'Dược mỹ phẩm', spec: 'Chai 125ml', resolvedPrice: '25.000đ',
    priceSourceLabel: 'Giá tự chỉnh (Đã lưu Drive)', sheetPrice: '24.000đ',
    misaStock: 40, daNangStock: 17, bdStock: 23, totalStock: 40,
    visible: true, availability: 'in_stock', sourceLabel: 'Tự thêm',
  }]);
  assert.ok(csvOut.startsWith('\uFEFFproduct_id,'));
  assert.match(csvOut, /price,nguon_gia,gia_drive_daily,ton_misa,ton_kho_da_nang,ton_kho_bd,tong_ton,quy_tac_ton_10/);
  assert.match(csvOut, /"Sữa rửa mặt, Cetaphil"/);
  assert.match(csvOut, /Giá tự chỉnh \(Đã lưu Drive\),24\.000đ,40,17,23,40,Còn hàng \(Đà Nẵng: 17 \| Bình Dương: 23\),/);
});

test('generates genuine MISA AMIS .xlsx for customers & sales invoices preserving leading-zero MST/phone', async () => {
  const customer = {
    id: 'cust-1',
    phone: '0905561550',
    email: 'ketoan@minhtam.vn',
    profile: {
      name: 'Nguyễn Minh Tâm',
      address: '12 Lê Duẩn',
      ward: 'Phường Hải Châu',
      province: 'Thành phố Đà Nẵng',
      business: {
        entityType: 'Nhà thuốc',
        businessName: 'Nhà thuốc Minh Tâm',
        legalRep: 'Nguyễn Minh Tâm',
        taxCode: '0402298788',
        licenses: {businessReg: {number: '32B8019905'}, pharmaEligibility: {number: '0371/DKKDD'}, gpp: {number: 'GPP-01'}},
      },
      invoice: {
        buyerFullName: 'Nguyễn Minh Tâm',
        companyName: 'Hộ Kinh Doanh Nhà thuốc Minh Tâm',
        taxCode: '0402298788',
        companyAddress: '12 Lê Duẩn, Phường Hải Châu, TP. Đà Nẵng',
        email: 'hoadon@minhtam.vn',
      },
    },
    admin: {misaCode: 'KH_MINHTAM', reviewStatus: 'approved', reviewNote: 'Đã duyệt bản gốc'},
  };
  assert.equal(suggestMisaCustomerCode(customer), 'KH_MINHTAM');
  assert.equal(suggestMisaCustomerCode({phone: '0905561550'}), 'KH561550');

  const custXlsx = exportCustomersToMisaXlsx([customer]);
  const parsedCust = await parseXlsx(custXlsx);
  assert.equal(parsedCust.rows.length, 1);
  assert.equal(parsedCust.rows[0]['Mã khách hàng (*)'], 'KH_MINHTAM');
  assert.equal(parsedCust.rows[0]['Tên khách hàng (*)'], 'Hộ Kinh Doanh Nhà thuốc Minh Tâm');
  assert.equal(parsedCust.rows[0]['Mã số thuế'], '0402298788');
  assert.equal(parsedCust.rows[0]['Điện thoại'], '0905561550');
  assert.equal(parsedCust.rows[0]['Số GPKD'], '32B8019905');
  assert.equal(parsedCust.rows[0]['Trạng thái duyệt'], 'Đã duyệt');

  const order = {
    requestId: 'abcd1234-1111-4111-8111-111111111111',
    createdAt: '2026-12-25T05:00:00.000Z',
    accountId: 'cust-1',
    account: customer,
    items: [
      {productId: '1146', name: 'Klenzit-c gel (tuýp/15gr)', quantity: 2, price: 100000},
      {productId: '2379', name: 'Sữa rửa mặt Cetaphil (C/125ml)', quantity: 1, price: 150000},
    ],
  };
  const prodMap = new Map([
    ['1146', {productId: '1146', skuCode: 'MISA_1146', category: 'Thuốc kê đơn'}],
    ['2379', {productId: '2379', category: 'Dược mỹ phẩm'}],
  ]);
  const ordXlsx = exportOrdersToMisaXlsx([order], {productsById: prodMap, vatMode: 'auto', warehouseCode: 'KHO_DN'});
  const parsedOrd = await parseXlsx(ordXlsx);
  assert.equal(parsedOrd.rows.length, 2);
  assert.equal(parsedOrd.rows[0]['Số chứng từ (*)'], 'BH-ABCD1234');
  assert.equal(parsedOrd.rows[0]['Mã khách hàng'], 'KH_MINHTAM');
  assert.equal(parsedOrd.rows[0]['Mã số thuế'], '0402298788');
  assert.equal(parsedOrd.rows[0]['Mã hàng (*)'], 'MISA_1146');
  assert.equal(parsedOrd.rows[0]['ĐVT'], 'Tuýp');
  assert.equal(parsedOrd.rows[0]['% thuế GTGT'], '5');
  assert.equal(parsedOrd.rows[0]['Tiền thuế GTGT'], '10000');
  assert.equal(parsedOrd.rows[0]['Tổng tiền thanh toán'], '210000');
  assert.equal(parsedOrd.rows[1]['ĐVT'], 'Chai');
  assert.equal(parsedOrd.rows[1]['% thuế GTGT'], '8');
  assert.equal(parsedOrd.rows[1]['Tiền thuế GTGT'], '12000');
});

test('exports affiliate customers and monthly rewards to multi-sheet .xlsx workbook', async () => {
  const bytes = exportAffiliateToXlsx({
    referCode: 'AT7K9M2P4X',
    customers: [
      {
        name: 'Nhà thuốc An Khang',
        entityType: 'Nhà thuốc',
        phone: '0905123456',
        province: 'Thành phố Đà Nẵng',
        referCode: 'AT7K9M2P4X',
        registeredAt: '2027-01-02T05:00:00.000Z',
        completedOrdersCount: 2,
        gmv: 50000000,
        firstOrderReward: 100000,
        revenueReward: 50000,
        totalReward: 150000,
        statusLabel: 'Đang tính thưởng',
      },
    ],
    monthlyRewards: [
      {
        month: '2027-01',
        monthLabel: '01/2027',
        customers: 1,
        newCustomers: 1,
        firstOrderCount: 1,
        gmv: 50000000,
        firstOrderReward: 100000,
        revenueReward: 50000,
        totalReward: 150000,
      },
    ],
  });
  const parsed = await parseXlsx(bytes);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0]['Tên khách hàng'], 'Nhà thuốc An Khang');
  assert.equal(parsed.rows[0]['Số điện thoại'], '0905123456');
  assert.equal(parsed.rows[0]['Tỉnh/Thành'], 'Thành phố Đà Nẵng');
  assert.equal(parsed.rows[0]['Tổng thưởng (VNĐ)'], '150000');
  assert.equal(parsed.rows[0]['Trạng thái'], 'Đang tính thưởng');

  const parsedMonthSheet = await parseXlsx(bytes, {sheetIndex: 1});
  assert.equal(parsedMonthSheet.rows.length, 1);
  assert.equal(parsedMonthSheet.rows[0]['Tháng'], '01/2027');
  assert.equal(parsedMonthSheet.rows[0]['Khách tính thưởng'], '1');
  assert.equal(parsedMonthSheet.rows[0]['GMV (VNĐ)'], '50000000');
  assert.equal(parsedMonthSheet.rows[0]['Thưởng đơn đầu (VNĐ)'], '100000');
  assert.equal(parsedMonthSheet.rows[0]['Thưởng doanh thu (VNĐ)'], '50000');
  assert.equal(parsedMonthSheet.rows[0]['Tổng thưởng (VNĐ)'], '150000');
});
