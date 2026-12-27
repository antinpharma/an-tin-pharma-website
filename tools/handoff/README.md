# Công cụ bàn giao nhánh `dev` (Windows)

Bộ script 1-click dùng khi bạn thay phiên làm việc giữa **Antigravity App (laptop Windows)** và **Antigravity Web** trên repo `antinpharma/an-tin-pharma-website`.

## Các file trong thư mục này

- **`sync-dev.bat` (khuyên dùng — 1 nút duy nhất):** Bấm đúp để tự kiểm tra trạng thái nhánh `dev` và trao đổi an toàn giữa laptop và GitHub:
  - **Chỉ GitHub có code mới, máy sạch:** tự động kéo về (`git pull --ff-only origin dev`) và in 5 commit gần nhất (cùng `HANDOFF.md` nếu có).
  - **Chỉ laptop có thay đổi mới:** hiển thị danh sách file/commit, hỏi xác nhận **`Y/N`** trước khi commit & push lên GitHub Public, tự chặn file nhạy cảm (`.env`, `.dev.vars`, `gha-creds-*.json`, `*.pem`, `*.key`, ...), cho phép nhập ghi chú bàn giao.
  - **Hai bên đã khớp sẵn:** báo *"đã đồng bộ sẵn"* và không làm gì.
  - **Cả hai bên cùng sửa / đang sửa dở trên `main` hoặc `master`:** **dừng an toàn** để tránh xung đột, ghi đè hoặc đẩy nhầm lên website thật `antinpharma.vn`.
- **`push-dev.bat`**: Chỉ đẩy code đang làm dở từ laptop lên nhánh `dev` (dùng được ngay cả khi Antigravity App vừa hết sạch usage).
  - Tự chặn nếu bạn đang ở nhánh `main` / `master` (không bao giờ đẩy nhầm lên website thật `antinpharma.vn`).
  - Tự chặn các file bí mật (`.env`, `.dev.vars`, `gha-creds-*.json`, `*.pem`, `*.key`, ...).
  - Cho phép nhập ghi chú bàn giao ngắn (hoặc bấm `Enter` để dùng mốc thời gian mặc định).
- **`pull-dev.bat`**: Chỉ kéo code mới nhất từ nhánh `dev` trên GitHub về máy.
  - Tự dừng nếu máy đang có file sửa dở chưa commit để tránh mất dữ liệu.
  - Tự tạo nhánh local `dev` theo `origin/dev` nếu lần đầu chạy trên máy.
  - Tự in 5 commit gần nhất (và nội dung `HANDOFF.md` nếu có) để bạn thấy ngay bản Web vừa làm gì.
- **`handoff.ps1`**: Script PowerShell 5.1 lõi đứng sau 3 file `.bat` trên (không cần tự sửa).

## Mẹo tạo nút bấm nhanh ngoài Desktop

Chuột phải vào `sync-dev.bat` → **Send to → Desktop (create shortcut)** để bấm đúp ngay ngoài màn hình chính khi đổi ca.

## Lưu ý bảo mật

Repo `antinpharma/an-tin-pharma-website` đang ở chế độ **Public**. Không ghi mật khẩu, API key, token hay thông tin nhạy cảm vào ghi chú commit hoặc `HANDOFF.md`.
