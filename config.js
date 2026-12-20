window.ANTIN_CONFIG = {
  // Nguồn danh mục Data sàn; workflow đọc riêng tư rồi xuất catalogue.js.
  GOOGLE_SHEET_URL: "https://docs.google.com/spreadsheets/d/1TEOQde1O0JoikDJJnIbe6sdpGl3GL76kJf1hQ_MapCU/edit",
  SHEET_NAME: "check",

  // Nguồn giá cho quy trình cập nhật catalogue: Google Sheet "Data sàn".
  // Tab check, tiêu đề dòng 2; chỉ MIENNAM. Nguồn mới dùng nghìn đồng (xác nhận 24/09/2026).
  PRICE_SOURCE_SHEET_URL: "https://docs.google.com/spreadsheets/d/1TEOQde1O0JoikDJJnIbe6sdpGl3GL76kJf1hQ_MapCU/edit",
  // Giữ trống URL đọc giá trực tiếp của trình duyệt vì nguồn có thể bị giới hạn quyền.
  // Đọc nguồn bằng tài khoản được cấp quyền rồi cập nhật giá vào catalogue.js.
  PRICE_SHEET_URL: "",
  PRICE_SHEET_NAME: "check",
  MANUAL_SHEET_NAME: "TuThem_GhiDe",
  PRICE_REGION: "MIENNAM",
  PRICE_MULTIPLIER: 1000,
  // Giá bán do chủ website xác nhận ngày 30/09/2026, đơn vị đồng.
  // Chỉ dùng khi không có dòng MIENNAM; không tự lấy giá từ miền khác.
  PRICE_FALLBACKS_VND: { "2986": 21100 },

  // Vắng Product ID + MIENNAM trong Check thì hết hàng (xác nhận 15/10/2026).
  // Đọc A:F để đối chiếu mã/miền và phân loại sản phẩm; không lấy giá/tên/hãng từ bảng này.
  AVAILABILITY_CHECK_SHEET_URL: "https://docs.google.com/spreadsheets/d/1CpMm628mW660UZ3FY-fYL9iOaiB-KsddxJZ16XTQPMA/edit",
  AVAILABILITY_CHECK_SHEET_NAME: "Check",

  // H:I:J chỉ đọc từ backup, ghép theo Product ID; tiêu đề ở dòng 1.
  DETAIL_SOURCE_SHEET_URL: "https://docs.google.com/spreadsheets/d/1AlreWSLbHiXHGP9BqdMH1WC_wVyEbV3pRREXVuD3r9k/edit",
  DETAIL_SHEET_NAME: "Sheet1",

  // Tồn kho MISA AMIS (TongHop_SKU!A:D) ghép với tồn Thuocsi Miền Nam (BD).
  // Rule xác nhận 20/12/2026: Tồn thực tế Kho Đà Nẵng = max(0, Tồn MISA - Tồn sàn BD);
  // Tổng tồn 2 kho = Kho Đà Nẵng + Kho BD; Tổng < 10 => Hết hàng; >= 10 => Còn hàng.
  MISA_STOCK_SHEET_URL: "https://docs.google.com/spreadsheets/d/1fxi9eZOEHIfXnhJiXmzj8sBtdUQz-EQMqoOz1P-1_OE/edit",
  MISA_STOCK_SHEET_NAME: "TongHop_SKU",
  MIN_TOTAL_STOCK: 10,

  // Zalo OA An Tín Pharma, theo mã QR được xác nhận ngày 18/11/2026.
  ZALO_URL: "https://zalo.me/4421242006656427924",
  // Chỉ bật sau khi Worker đã ghép đúng tài khoản nhận đơn. Không đặt Bot Token ở đây.
  ORDER_API_URL: "https://antin-orders.minhtran123hehe.workers.dev/orders",
  // Ẩn giá khỏi catalogue công khai; giá chỉ trả về qua Worker khi khách đã đăng nhập tài khoản.
  PRIVATE_PRICES: true,
  FACEBOOK_URL: "https://www.facebook.com/profile.php?id=61594629503087"
};
