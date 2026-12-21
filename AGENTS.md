# An Tín Pharma Website

## Project purpose
Website catalogue công khai của An Tín Pharma.
Khách hàng xem sản phẩm, giá, hoạt chất, chỉ định và liên hệ qua Zalo/Facebook.

## Deployment
- Repository: antinpharma/an-tin-pharma-website
- Website: https://antinpharma.vn/
- Branch production: main
- Hosting: Cloudflare Workers Static Assets (`antin-website`, cấu hình `workers/wrangler-website.jsonc`, entrypoint `workers/website.mjs`, đóng gói qua `scripts/build-site.mjs --cloudflare`) song song GitHub Pages dự phòng. Workflow `.github/workflows/daily-prices.yml` triển khai cả GitHub Pages và Cloudflare Workers (khi có secret `CLOUDFLARE_API_TOKEN` quyền `Workers Scripts: Edit`) trước bước xác minh `verify`.
- Workflow `.github/workflows/daily-prices.yml` đồng bộ khi push lên main, chạy thủ công hoặc lúc 11:17 hằng ngày theo giờ Việt Nam (cron `17 4 * * *`). Người dùng xác nhận ngày 04/10/2026: vẫn đồng bộ dữ liệu Data sàn hiện có theo lịch dù sếp chưa cập nhật ngày nguồn. Lịch dự phòng 11:47, 12:17 và 15:47 (cron `47 4 * * *`, `17 5 * * *`, `47 8 * * *`) chỉ bỏ qua khi đã đọc thành công từ 11:17 hôm nay, ngày nguồn đã là hôm nay (`freshness === 'fresh'`) và xác minh catalogue/index/status đã xuất bản khớp; nếu lúc 11:17 nguồn vẫn là ngày cũ thì lịch dự phòng vẫn chạy lại để bắt kịp bản cập nhật muộn (không gửi thêm email vì chỉ Cloudflare Worker quản lý hạn mức 2 email/ngày). Lần chạy trước 11:17 không thay thế lịch ngày hôm đó. Ngày nguồn cũ/không xác định không chặn đồng bộ hay email xác nhận; giữ nguyên ngày nguồn và ghi rõ trong báo cáo, không coi là giá mới hôm nay. GitHub có thể trễ hoặc bỏ lượt; không cam kết chính xác theo phút.
- Mỗi lượt đồng bộ thành công ghi `data/catalogue-status.json` với thời điểm kiểm tra, thời điểm nguồn, số thay đổi và SHA-256 catalogue (không ghi số lượng tồn). Triển khai cả dấu thời gian này khi giá không đổi; lỗi đọc nguồn không cập nhật dấu thời gian. Sau Pages, kiểm tra catalogue/index/status đang phục vụ khớp lần chạy.
- Người dùng xác nhận ngày 03/10/2026: email giá tối đa 2 lần/ngày theo giờ Việt Nam, gồm tối đa 1 cảnh báo và 1 xác nhận. Chỉ Worker `antin-price-scheduler` gửi email tới `nguyenphuockhaimkn@gmail.com`, dùng Cloudflare Secret `PRICE_REPORT_APP_PASSWORD`; GitHub job `notify` chỉ lưu báo cáo vào Actions Summary, không gửi SMTP sau mỗi push/lượt retry. Chưa có secret thì không báo đã gửi. Email lỗi không được làm mất catalogue đã triển khai.

## Independent scheduler
- Worker riêng `antin-price-scheduler`, cấu hình `workers/wrangler-price-scheduler.jsonc`; không sửa Worker đặt hàng để hẹn giờ giá. Kiểm tra mỗi 10 phút 11:17–18:57 giờ Việt Nam; lần đọc từ 11:17 hôm nay + SHA-256 catalogue + phiên bản index phải khớp trước khi bỏ qua. Xác nhận đồng bộ không phụ thuộc ngày nguồn; email ghi riêng thời điểm đồng bộ và thời điểm nguồn. Nguồn cũ không phát sinh cảnh báo chưa đồng bộ; cảnh báo từ 12h chỉ khi chưa xác minh được lần đồng bộ theo lịch.
- Secret Cloudflare `GITHUB_SCHEDULER_TOKEN`: fine-grained token chỉ Actions read/write trên repo này. `PRICE_REPORT_APP_PASSWORD`: Gmail app password cho đường cảnh báo độc lập. Không đọc ngược GitHub Secrets hoặc chép credential GitHub rộng sang Cloudflare. Chưa kiểm thử credential thực tế thì không báo đã kích hoạt đầy đủ.
- Dùng Durable Object lưu lease và cooldown; không gọi thêm nếu workflow main đang chờ/đang chạy. Sau 3 lần thử, giãn gọi lại từ 10 lên 30 phút. Từ 12h gửi cảnh báo khi chưa xác minh; email tối đa một lần thử mỗi loại/ngày và tối đa 2 lần thử tổng/ngày, kể cả admin test và SMTP không rõ kết quả; không tự retry SMTP. Giữ trạng thái đã gửi qua deploy/restart, reset theo ngày Việt Nam. `/health` chỉ đọc, không chứa bí mật, hiển thị hạn mức email. Kiểm thử `workers/price-scheduler.test.mjs`.
- Khi đọc website lỗi hoặc dữ liệu chưa khớp, thử đọc lại toàn bộ một lần. Lưu riêng lần xác minh thành công trong ngày; lỗi truy cập sau đó không được báo rằng chưa đồng bộ và không gọi lại workflow chỉ vì không truy cập được. Lỗi truy cập phải kéo dài ít nhất 3 lượt kiểm tra trong 20 phút mới cảnh báo riêng về khả năng kiểm tra website. Dữ liệu thực sự không khớp vẫn chạy lại đồng bộ và cảnh báo đúng nguyên nhân; không dùng lần xác minh cũ để báo website hiện tại đang hoạt động.

## Product workflow
1. Ảnh sản phẩm được upload vào Google Drive.
2. Tên file ảnh được dùng để nhận diện sản phẩm.
3. Nếu sản phẩm đã có dữ liệu catalogue:
   - KHÔNG query lại web.
   - Đồng bộ A:G từ Data sàn; H:I:J chỉ từ backup. Ghép theo Product ID + MIENNAM, không theo số dòng. Ô trống giữ thông tin cũ và ảnh cũ.
4. Nếu sản phẩm mới:
   - Thêm từ dòng MIENNAM trong Data sàn. Thông tin còn thiếu hiển thị "Đang cập nhật", không tự đoán hoặc tra lại hàng loạt ngoài yêu cầu.
5. Danh mục và giá lấy từ Google Sheet "Data sàn": https://docs.google.com/spreadsheets/d/1TEOQde1O0JoikDJJnIbe6sdpGl3GL76kJf1hQ_MapCU/edit
   - Tab `check`: dòng 1 là thời điểm cập nhật, dòng 2 là tiêu đề cột.
   - Đọc bằng tài khoản được cấp quyền; không yêu cầu công khai bảng nguồn.
   - Ghép chính xác `product_id` với Product ID trong catalogue, đọc giá dạng số gốc (UNFORMATTED_VALUE).
   - Chỉ đọc A:G. Đồng bộ product_name, brand, product_category và giá; cột G Tồn khả dụng là tồn kho Thuocsi Miền Nam (`BD`). Quy tắc tồn kho 2 kho (xác nhận ngày 20/12/2026): ghép thêm bảng MISA `MISA - Giá nhập xuất kho` (`https://docs.google.com/spreadsheets/d/1fxi9eZOEHIfXnhJiXmzj8sBtdUQz-EQMqoOz1P-1_OE/edit`, tab `TongHop_SKU!A:D`) — **tồn thực tế Kho Đà Nẵng = `max(0, Tồn MISA − Tồn sàn BD)`**, **tổng tồn 2 kho = `Kho Đà Nẵng + Kho BD` (`< 10` ⇒ `Hết hàng`, `≥ 10` ⇒ `Còn hàng`)**. Website công khai (`catalogue.js`) chỉ xuất trạng thái tổng và trạng thái 2 kho (`warehouses: { dn, bd }`), không xuất số lượng tồn; số tồn `BD` được đẩy riêng tư cùng bảng giá lên Worker `antin-orders` (`POST /admin/prices`), còn snapshot kho MISA đẩy qua `POST /admin/misa` để hiển thị báo cáo tồn 2 kho (`Kho Đà Nẵng` & `Kho BD`) bên trong Seller Center có đăng nhập quản trị. **Quy tắc bắt buộc về link MISA (xác nhận ngày 21/12/2026):** luôn duy trì nguyên link Google Sheet `MISA - Giá nhập xuất kho` (`1fxi9eZOEHIfXnhJiXmzj8sBtdUQz-EQMqoOz1P-1_OE`) và quyền chia sẻ `anyoneWithLink` (`reader` / Người xem) như hiện tại để sếp xem dữ liệu mọi lúc; **tuyệt đối không tắt, thu hồi hoặc thay đổi quyền truy cập link MISA này** (vẫn giữ URL các Sheet nội bộ tách khỏi `config.js` công khai trên trình duyệt trong `scripts/sync-config.json`). Sản phẩm hết hàng không thêm vào giỏ hoặc gửi đơn, vẫn liên hệ Zalo được. Không đọc H:I:J trong file Data sàn vì có thể lệch dòng sau cập nhật hệ thống.
   - Người dùng xác nhận ngày 15/10/2026 (cập nhật 14/12/2026): đối chiếu thêm file Check Daily https://docs.google.com/spreadsheets/d/1CpMm628mW660UZ3FY-fYL9iOaiB-KsddxJZ16XTQPMA/edit ; tab `Check`, tiêu đề dòng 2, đọc A:F để lấy `product_id`, `sales_region_code` và cột F `product_category` (Thuốc kê đơn, Thuốc không kê đơn, Thực phẩm chức năng, Dược mỹ phẩm, Thiết bị và vật tư y tế, Hàng tiêu dùng...). Product ID không có dòng MIENNAM trong tab này hiển thị “Hết hàng”, giữ sản phẩm/ảnh/mô tả/phân loại cũ và chặn đặt hàng như tồn 0. Có dòng trong Check vẫn giữ kết quả tồn từ Data sàn, không tự coi là còn hàng; đồng bộ cột F `product_category` khi có giá trị hợp lệ (ô trống giữ phân loại hiện có). Không dùng giá, tên hoặc hãng từ Check Daily. Đọc lỗi, sai cấu trúc, lỗi công thức/mâu thuẫn cột F hoặc không có mã MIENNAM hợp lệ thì dừng đồng bộ, không ghi catalogue/status.
   - Hoạt chất, Chỉ định, link ảnh URL lấy từ backup: https://docs.google.com/spreadsheets/d/1AlreWSLbHiXHGP9BqdMH1WC_wVyEbV3pRREXVuD3r9k/edit ; tab `Sheet1`, tiêu đề dòng 1. Chỉ dùng Product ID + sales_region_code để ghép H:I:J; không dùng tên, giá, tồn kho trong backup.
   - Mọi lần tra cứu bổ sung sau này điền H:I trong backup, chỉ điền ô trống của đúng Product ID miền Nam. Người dùng cập nhật ảnh ở J trong backup. Không sắp xếp riêng H:I:J; phải giữ cả dòng A:J gắn với Product ID.
   - Tải URL ảnh trong backup về `images/sheet`. URL trống hoặc tải lỗi giữ ảnh cũ. Hiện hỗ trợ CDN `cdn-gcs.thuocsi.vn`; không xóa ảnh cũ. Giữ quy cách cũ trong catalogue.
   - `scripts/sync-prices.mjs` đọc nguồn qua Google Sheets API. Khi `PRIVATE_PRICES: true` (xác nhận ngày 14/12/2026): bảng giá được đẩy riêng tư lên Cloudflare Worker `antin-orders` (`POST /admin/prices` bằng secret `PRICE_SYNC_KEY`), còn `catalogue.js` công khai trên GitHub/Pages **không chứa giá**; trình duyệt chỉ nhận giá qua `POST /prices` sau khi khách đăng nhập tài khoản. Đơn hàng `POST /orders` cũng đối chiếu trực tiếp từ bảng giá lưu trong Worker (fail-closed 503 nếu chưa có bảng giá). Tài khoản hỗ trợ đăng nhập bằng SĐT hoặc Email, mật khẩu tối thiểu 8 ký tự, phiên lưu 8 giờ trên `localStorage`, và quên mật khẩu qua mã xác nhận 6 số gửi về Zalo Bot An Tín (`/auth/reset/request`, `/auth/reset/confirm`).
   - Workflow dùng Workload Identity Federation với service account `antin-price-reader@learned-surge-310713.iam.gserviceaccount.com`, scope chỉ đọc Sheets; cần quyền Người xem trên Data sàn, backup và Check Daily, không dùng khóa JSON.
   - Khi danh mục/giá thay đổi, tự commit `catalogue.js` và phiên bản cache trong `index.html`, rồi triển khai Pages ngay trong workflow. Không tự xóa sản phẩm cũ khi vắng trong nguồn.
   - Lỗi truy cập/API hoặc sai cấu trúc nguồn: dừng, không ghi catalogue. Giá thiếu, không hợp lệ hoặc trùng ID miền Nam có giá khác nhau: dùng "Liên hệ".
6. Chỉ dùng sales_region_code = MIENNAM.
7. Nguồn Data sàn cập nhật lại dùng nghìn đồng: PRICE_MULTIPLIER = 1000. Người dùng xác nhận ngày 24/09/2026: 113 → 113.000đ, 322 → 322.000đ. Quy ước này thay thế xác nhận ngày 23/09. Không tự suy đoán hệ số khi nguồn đổi; kiểm tra chặn thay đổi giá hàng loạt 1.000 lần trước khi xuất bản.
8. Nếu không chắc giá, dùng "Liên hệ", không đoán.
   - Ngoại lệ được người dùng xác nhận ngày 30/09/2026: Candid cream Glenmark 20g, Product ID 2986, giá bán 21.100đ. Lưu ở `config.js` → `PRICE_FALLBACKS_VND` (đơn vị đồng), chỉ áp dụng khi nguồn thiếu dòng MIENNAM. Nếu có dòng MIENNAM thì dùng giá nguồn; giá nguồn sai hoặc mâu thuẫn vẫn là "Liên hệ". Không tự thêm ngoại lệ hoặc lấy giá miền Bắc cho sản phẩm khác.
9. Ảnh public của website được mirror vào repository GitHub.

## Important files
- index.html: cấu trúc trang
- style.css: giao diện
- app.js: logic website
- config.js: Facebook, Zalo và cấu hình
- catalogue.js: dữ liệu catalogue public
- product-groups.js: nhóm duyệt sản phẩm theo Product ID, độc lập với product_category trong Sheet; mã chưa được rà soát vào “Chưa phân nhóm”. Khi thêm nhóm mới, cập nhật kiểm thử scripts/product-groups.test.mjs.
- product-departments.js: gợi ý duyệt theo khoa, cho phép một Product ID ở nhiều khoa; dùng nhóm đã rà soát và danh sách ID được đối chiếu với catalogue. Không suy ra dùng cho trẻ em/phụ nữ mang thai từ tên, dạng bào chế hoặc từ khóa. Kiểm thử cùng scripts/product-groups.test.mjs; thêm file này vào gói GitHub Pages. Nhóm và khoa nằm dưới danh sách sản phẩm, có liên kết nhảy nhanh ở đầu.
- Người dùng yêu cầu rà soát lại phân nhóm/chuyên khoa ngày 24/10/2026. Căn cứ và nguồn chính nằm ở `docs/product-filter-review.md`. Chỉ sửa phân loại duyệt; không ghi đè hoạt chất/chỉ định trong catalogue hay backup từ lượt rà soát này. Ưu tiên công dụng chính và đường dùng; không đưa mọi kháng sinh toàn thân vào Da liễu/Tai mũi họng chỉ vì chỉ định thứ cấp. Nhi ưu tiên sản phẩm dành cho trẻ được đối chiếu riêng, không lấy mọi thuốc người lớn có thêm liều vị thành niên. Mã mới vẫn cần rà soát theo Product ID.
- Khoa và nhóm là hai bộ lọc kết hợp: đổi một lựa chọn phải giữ lựa chọn còn lại. Số đếm tính theo bộ lọc còn lại cùng từ khóa/danh mục, không báo số tổng không tương ứng với kết quả đang lọc. Kiểm thử `facetCounts` và thao tác kết hợp/xóa bộ lọc trên desktop/mobile.
- images/: ảnh sản phẩm public

## Contact
- Zalo OA An Tín Pharma: https://zalo.me/4421242006656427924 (thay Zalo cá nhân 0905561550 theo xác nhận ngày 18/11/2026).
- Facebook: https://www.facebook.com/profile.php?id=61594629503087

## Rules for Codex
- Không xóa dữ liệu sản phẩm đang hoạt động nếu không được yêu cầu.
- Không thay đổi Product ID tùy ý.
- Không query lại thông tin thuốc nếu sản phẩm đã có data đầy đủ.
- Không tự bịa chỉ định, hoạt chất, quy cách hoặc giá.
- Trước khi sửa lớn, giải thích ngắn các file sẽ thay đổi.
- Giữ website responsive trên desktop và mobile.
- Không làm hỏng GitHub Pages.
- Sau khi sửa, kiểm tra lỗi JavaScript và đường dẫn file.
- Không commit secret, password, API key hoặc token vào GitHub.
- Luôn duy trì nguyên link Google Sheet `MISA - Giá nhập xuất kho` (`1fxi9eZOEHIfXnhJiXmzj8sBtdUQz-EQMqoOz1P-1_OE`) với quyền chia sẻ `anyoneWithLink` (`reader`) như hiện tại để sếp xem dữ liệu mọi lúc; không gỡ hoặc khóa quyền truy cập link MISA này.
