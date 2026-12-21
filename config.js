window.ANTIN_CONFIG = {
  // Zalo OA An Tín Pharma, theo mã QR được xác nhận ngày 18/11/2026.
  ZALO_URL: "https://zalo.me/4421242006656427924",
  // Custom Domain riêng trên Cloudflare Workers (antin-orders), tránh phụ thuộc .workers.dev.
  ORDER_API_URL: "https://api.antinpharma.vn/orders",
  // Ẩn giá khỏi catalogue công khai; giá chỉ trả về qua Worker khi khách đã đăng nhập tài khoản.
  PRIVATE_PRICES: true,
  // Cloudflare Turnstile (managed) chống bot cho đăng ký, quên mật khẩu và góp ý.
  TURNSTILE_SITEKEY: "0x4AAAAAAG5BSUxD6Oh-vpUY",
  FACEBOOK_URL: "https://www.facebook.com/profile.php?id=61594629503087"
};
